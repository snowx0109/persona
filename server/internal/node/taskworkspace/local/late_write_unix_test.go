//go:build linux || darwin

package local

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/nwverse/persona/server/internal/node/taskworkspace/local/managedworkspace"
	repository "github.com/nwverse/persona/server/internal/repositorywire"
	"github.com/nwverse/persona/server/internal/taskworkspace"
)

const lateIgnoreRules = "*.log\ncache/\n"

var lateFiles = map[string]string{
	"untracked":        "late.txt",
	"untracked nested": "notes/deep/late.txt",
	"ignored":          "late.log",
	"ignored nested":   "cache/deep/late.bin",
}

// lateHost runs a step inside the occupancy check each path makes after its last scan of the files.
type lateHost struct {
	reclaimHost
	at    int
	calls int
	write func()
}

// movedBusyHost sees a process only once the checkout has left its path.
type movedBusyHost struct {
	reclaimHost
	checkout string
}

func (h *lateHost) ProcessBusy(context.Context, string) (bool, error) {
	if h.calls++; h.calls == h.at {
		h.write()
	}
	return false, nil
}

func (h *movedBusyHost) ProcessBusy(_ context.Context, path string) (bool, error) {
	return path != h.checkout, nil
}

func ignoreLateFiles(t *testing.T, common string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(mkdir(t, filepath.Join(common, "info")), "exclude"), []byte(lateIgnoreRules), 0o600); err != nil {
		t.Fatal(err)
	}
}

func writeLate(t *testing.T, checkout, rel string) {
	t.Helper()
	file := filepath.Join(checkout, rel)
	mkdir(t, filepath.Dir(file))
	if err := os.WriteFile(file, []byte("late work\n"), 0o600); err != nil {
		t.Fatal(err)
	}
}

// checkKept wants the late file and the whole checkout in place, still registered under its own path.
func checkKept(t *testing.T, repo, checkout, rel string) {
	t.Helper()
	if data, err := os.ReadFile(filepath.Join(checkout, rel)); err != nil || string(data) != "late work\n" {
		t.Fatalf("the late file is lost: %q, %v", data, err)
	}
	if out, err := Git(t.Context(), checkout, "status", "--porcelain", "--untracked-files=no"); err != nil || out != "" {
		t.Fatalf("the kept checkout is damaged: %q, %v", out, err)
	}
	checkRegistered(t, repo, checkout, true)
}

func checkRegistered(t *testing.T, repo, checkout string, want bool) {
	t.Helper()
	out := workspaceGit(t, repo, "worktree", "list", "--porcelain")
	if got := strings.Contains(out, "worktree "+checkout+"\n"); got != want {
		t.Fatalf("registered = %t, want %t:\n%s", got, want, out)
	}
	if strings.Contains(out, "prunable") || strings.Contains(out, "locked") {
		t.Fatalf("inconsistent registrations:\n%s", out)
	}
	if left, _ := filepath.Glob(filepath.Join(filepath.Dir(checkout), ".persona-rm-*")); len(left) != 0 {
		t.Fatalf("left behind: %v", left)
	}
}

// gitWritingOnce puts a git first in PATH that writes file just before the first command holding pattern, then runs
// the real git. The commands of every removal pass through it.
func gitWritingOnce(t *testing.T, pattern, file string) {
	t.Helper()
	real, err := exec.LookPath("git")
	if err != nil {
		t.Fatal(err)
	}
	dir := workspaceTemp(t)
	script := fmt.Sprintf(`#!/bin/sh
case "$*" in
*'%s'*)
  if [ ! -e '%s/done' ]; then
    : > '%s/done'
    mkdir -p "$(dirname '%s')" && echo 'late work' > '%s'
  fi ;;
esac
exec '%s' "$@"
`, pattern, dir, dir, file, file, real)
	if err := os.WriteFile(filepath.Join(dir, "git"), []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Cleanup(func() {
		if _, err := os.Stat(filepath.Join(dir, "done")); err != nil {
			t.Error("no git command reached the point of the late write")
		}
	})
}

func TestReclaimKeepsLateWrites(t *testing.T) {
	for name, rel := range lateFiles {
		t.Run(name, func(t *testing.T) {
			s, repo, ready, req := reclaimLocalFixture(t)
			ignoreLateFiles(t, filepath.Join(repo, ".git"))
			checkout := ready.Repositories[0].Path
			// Two checks surround the scans; the third directly precedes the removal.
			h := &lateHost{at: 3, write: func() { writeLate(t, checkout, rel) }}
			s.host = h
			req.Reclaim = &taskworkspace.ReclaimRequest{Attempt: 1}
			got := reclaimCall(t, s, taskworkspace.ReclaimMethod, req)
			if h.calls < h.at || got.Error == nil || got.Error.Code != "cleanup_failed" || got.Repositories[0].Removed {
				t.Fatalf("calls=%d error=%+v", h.calls, got.Error)
			}
			checkKept(t, repo, checkout, rel)

			// Once the file is gone, the same workspace is reclaimed as usual.
			if err := os.RemoveAll(filepath.Join(checkout, strings.Split(rel, "/")[0])); err != nil {
				t.Fatal(err)
			}
			req.Reclaim.Attempt++
			if got = reclaimCall(t, s, taskworkspace.ReclaimMethod, req); got.Error != nil || got.State != "removed" {
				t.Fatalf("clean reclaim: %+v", got.Error)
			}
			checkRegistered(t, repo, checkout, false)
		})
	}
}

func TestSelectedReclaimKeepsLateWrites(t *testing.T) {
	for name, rel := range lateFiles {
		t.Run(name, func(t *testing.T) {
			s, repo, ready, req := reclaimLocalFixture(t)
			ignoreLateFiles(t, filepath.Join(repo, ".git"))
			checkout := ready.Repositories[0].Path
			req.Reclaim = &taskworkspace.ReclaimRequest{Targets: []repository.StorageTarget{CheckoutStorageTarget(&ready, &ready.Repositories[0])}}
			preview := reclaimCall(t, s, taskworkspace.ReclaimPreviewMethod, req)
			if len(preview.StoragePreview) != 1 || preview.StoragePreview[0].SkipReason != "" {
				t.Fatalf("preview: %+v", preview.StoragePreview)
			}
			req.Reclaim.Targets[0] = preview.StoragePreview[0].StorageTarget
			req.Reclaim.Attempt = 1
			h := &lateHost{at: 3, write: func() { writeLate(t, checkout, rel) }}
			s.host = h
			got := reclaimCall(t, s, taskworkspace.ReclaimSelectedMethod, req)
			if h.calls < h.at || got.Error == nil || len(got.StorageRemovals) != 1 || got.StorageRemovals[0].SkipReason != "cleanup_failed" {
				t.Fatalf("calls=%d removals=%+v error=%+v", h.calls, got.StorageRemovals, got.Error)
			}
			checkKept(t, repo, checkout, rel)
		})
	}
}

func TestReclaimRefusesProcessSeenOnlyInTheMovedCheckout(t *testing.T) {
	s, repo, ready, req := reclaimLocalFixture(t)
	checkout := ready.Repositories[0].Path
	s.host = &movedBusyHost{checkout: checkout}
	req.Reclaim = &taskworkspace.ReclaimRequest{Attempt: 1}
	if got := reclaimCall(t, s, taskworkspace.ReclaimMethod, req); got.Error == nil || got.Error.Code != "cleanup_failed" {
		t.Fatalf("error = %+v", got.Error)
	}
	checkRegistered(t, repo, checkout, true)
}

func TestWorktreeReclaimKeepsLateWrites(t *testing.T) {
	for name, rel := range lateFiles {
		t.Run(name, func(t *testing.T) {
			w := reclaimFixture(t)
			ignoreLateFiles(t, filepath.Join(w.repo, ".git"))
			a := taskWorktree(t, w, "todo_late")
			wrote := false
			w.host.processBusy = func(context.Context, string) (bool, error) {
				if !wrote {
					wrote = true
					writeLate(t, a.Path, rel)
				}
				return false, nil
			}
			res, err := w.svc.WorktreeReclaim(t.Context(), a.Path, a.Branch)
			if !wrote || res.Removed || reclaimRefusalCode(err) != "worktree_failed" {
				t.Fatalf("wrote=%t %+v, %v", wrote, res, err)
			}
			checkKept(t, w.repo, a.Path, rel)
		})
	}
}

func TestOwnedReclaimKeepsLateWrites(t *testing.T) {
	for name, rel := range lateFiles {
		t.Run(name, func(t *testing.T) {
			w := reclaimFixture(t)
			ignoreLateFiles(t, filepath.Join(w.repo, ".git"))
			checkout := filepath.Join(mkdir(t, filepath.Join(w.home, ".herdr", "worktrees", "proj")), "persona-late")
			runPullGit(t, w.repo, "worktree", "add", "-b", "persona/late", checkout)
			calls := 0
			w.host.processBusy = func(context.Context, string) (bool, error) {
				if calls++; calls == 2 { // The first belongs to the inspection, before its scan.
					writeLate(t, checkout, rel)
				}
				return false, nil
			}
			res, err := w.svc.ReclaimOwnedWorktree(t.Context(), repository.ReclaimOwnedWorktreeRequest{
				Target: repository.StorageTarget{Kind: repository.StorageOwnedWorktree}, Path: checkout,
			})
			if err != nil || calls < 2 || res.Removed || res.SkipReason != "cleanup_failed" {
				t.Fatalf("calls=%d %+v, %v", calls, res, err)
			}
			checkKept(t, w.repo, checkout, rel)
		})
	}
}

func TestAgentWorktreeRemovalKeepsLateWrites(t *testing.T) {
	for name, rel := range lateFiles {
		t.Run(name, func(t *testing.T) {
			w := reclaimFixture(t)
			ignoreLateFiles(t, filepath.Join(w.repo, ".git"))
			a := taskWorktree(t, w, "todo_late")
			// Ignored files the user had before asking for the removal go with the worktree.
			if err := os.WriteFile(filepath.Join(a.Path, "before.log"), []byte("old\n"), 0o600); err != nil {
				t.Fatal(err)
			}
			st, err := w.host.LocalStatus(t.Context(), a.Path)
			if err != nil || st.Dirty != 0 {
				t.Fatalf("status: %+v, %v", st, err)
			}
			t.Run("late", func(t *testing.T) {
				// The first command after the inspection of the ignored files.
				gitWritingOnce(t, "rev-parse --verify HEAD", filepath.Join(a.Path, rel))
				if res, err := w.svc.RemoveCheckout(t.Context(), st, true, false, nil, nil); err == nil || res.Removed || res.BranchDeleted {
					t.Fatalf("removed: %+v", res)
				} else if strings.Contains(err.Error(), ".persona-rm-") {
					t.Fatalf("the refusal names a path the user never saw: %v", err)
				}
				checkKept(t, w.repo, a.Path, rel)
				if _, err := os.Stat(filepath.Join(a.Path, "before.log")); err != nil {
					t.Fatal(err)
				}
			})
			if err := os.RemoveAll(filepath.Join(a.Path, strings.Split(rel, "/")[0])); err != nil {
				t.Fatal(err)
			}
			if res, err := w.svc.RemoveCheckout(t.Context(), st, true, false, nil, nil); err != nil || !res.Removed || !res.BranchDeleted {
				t.Fatalf("clean removal: %+v, %v", res, err)
			}
			checkRegistered(t, w.repo, a.Path, false)
		})
	}
}

// A writer that knows only the original path recreates it instead of reaching the files under deletion.
func TestAgentWorktreeRemovalLeavesRecreatedPath(t *testing.T) {
	w := reclaimFixture(t)
	ignoreLateFiles(t, filepath.Join(w.repo, ".git"))
	a := taskWorktree(t, w, "todo_late")
	st, err := w.host.LocalStatus(t.Context(), a.Path)
	if err != nil {
		t.Fatal(err)
	}
	gitWritingOnce(t, "worktree remove", filepath.Join(a.Path, "late.log"))
	if res, err := w.svc.RemoveCheckout(t.Context(), st, false, false, nil, nil); err != nil || !res.Removed {
		t.Fatalf("%+v, %v", res, err)
	}
	if data, err := os.ReadFile(filepath.Join(a.Path, "late.log")); err != nil || string(data) != "late work\n" {
		t.Fatalf("the late file is lost: %q, %v", data, err)
	}
	checkRegistered(t, w.repo, a.Path, false)
}

func TestCleanupKeepsLateWrites(t *testing.T) {
	for name, rel := range lateFiles {
		t.Run(name, func(t *testing.T) {
			home := workspaceTemp(t)
			s := testService(&Service{home: home, dir: filepath.Join(home, ".persona")})
			s.host = reclaimHost{}
			plan := workspacePlan(t, home, repository.LayoutContainer, workspaceRemote(t, "main"), workspaceRemote(t, "main"))
			req := taskworkspace.Request{WorkspaceID: "ws_late", OperationID: "op_late", Plan: plan}
			ready := reclaimCall(t, s, "prepare", req)
			if ready.State != "ready" || len(ready.Repositories) != 2 {
				t.Fatalf("prepare: %+v", ready.Error)
			}
			first, last := ready.Repositories[0], ready.Repositories[1]
			ignoreLateFiles(t, last.CommonDir)
			// Every member is inspected before the first one goes, so removing it is the last one's window.
			t.Run("late", func(t *testing.T) {
				gitWritingOnce(t, "worktree remove", filepath.Join(last.Path, rel))
				got := reclaimCall(t, s, "cleanup", req)
				if got.Error == nil || got.Error.Code != "cleanup_failed" || got.Error.Path != last.Path {
					t.Fatalf("cleanup: %+v", got.Error)
				}
				checkRegistered(t, first.CommonDir, first.Path, false)
				checkKept(t, last.CommonDir, last.Path, rel)
			})
			if err := os.RemoveAll(filepath.Join(last.Path, strings.Split(rel, "/")[0])); err != nil {
				t.Fatal(err)
			}
			if got := reclaimCall(t, s, "cleanup", req); got.Error != nil || got.State != "removed" {
				t.Fatalf("clean cleanup: %+v", got.Error)
			}
			checkRegistered(t, last.CommonDir, last.Path, false)
		})
	}
}

func TestDiscardKeepsLateWrites(t *testing.T) {
	for name, rel := range lateFiles {
		t.Run(name, func(t *testing.T) {
			s, repo, ready, req := reclaimLocalFixture(t)
			ignoreLateFiles(t, filepath.Join(repo, ".git"))
			e, lock, err := s.LockBackendReceipt(req.WorkspaceID, "start", "")
			if err != nil {
				t.Fatal(err)
			}
			defer lock.Close()
			r := &e.journal.Repositories[0]
			checkout := ready.Repositories[0].Path
			t.Run("late", func(t *testing.T) {
				gitWritingOnce(t, "rev-parse --verify --quiet refs/heads/", filepath.Join(checkout, rel))
				if e.discardUnusedWorktree(t.Context(), r) {
					t.Fatal("discarded")
				}
				checkKept(t, repo, checkout, rel)
			})
			if err := os.RemoveAll(filepath.Join(checkout, strings.Split(rel, "/")[0])); err != nil {
				t.Fatal(err)
			}
			if !e.discardUnusedWorktree(t.Context(), r) {
				t.Fatal("an unused checkout was kept")
			}
			checkRegistered(t, repo, checkout, false)
		})
	}
}

// A process that stopped between the move and the deletion leaves the files under the sibling name. The next request
// for the workspace finds them again.
func TestInterruptedReclaimIsUndoneByTheNextRequest(t *testing.T) {
	s, repo, ready, req := reclaimLocalFixture(t)
	checkout := ready.Repositories[0].Path
	writeLate(t, checkout, "late.txt")
	func() {
		defer func() { _ = recover() }()
		_ = managedworkspace.RemoveAside(t.Context(), checkout, func(context.Context, string) string { panic("the process stops here") }, nil)
	}()
	if _, err := os.Lstat(checkout); !os.IsNotExist(err) {
		t.Fatalf("the checkout did not move: %v", err)
	}
	if got := reclaimCall(t, s, "inspect", req); got.Error != nil || !got.Repositories[0].Dirty {
		t.Fatalf("inspect: %+v", got)
	}
	checkKept(t, repo, checkout, "late.txt")
}

// A copy of a worktree carries its .git file. Asking to remove the copy must not reach the original.
func TestAgentWorktreeRemovalRefusesACopy(t *testing.T) {
	w := reclaimFixture(t)
	a := taskWorktree(t, w, "todo_original")
	other := filepath.Join(filepath.Dir(a.Path), "copy")
	if err := os.CopyFS(other, os.DirFS(a.Path)); err != nil {
		t.Fatal(err)
	}
	admin := strings.TrimSpace(runPullGit(t, a.Path, "rev-parse", "--absolute-git-dir"))
	before, err := os.ReadFile(filepath.Join(admin, "gitdir"))
	if err != nil {
		t.Fatal(err)
	}
	st, err := w.host.LocalStatus(t.Context(), other)
	if err != nil || !st.Worktree || st.Dirty != 0 {
		t.Fatalf("status: %+v, %v", st, err)
	}
	if res, err := w.svc.RemoveCheckout(t.Context(), st, true, false, nil, nil); err == nil || res.Removed || res.BranchDeleted {
		t.Fatalf("removed: %+v", res)
	}
	if after, err := os.ReadFile(filepath.Join(admin, "gitdir")); err != nil || string(after) != string(before) {
		t.Fatalf("the original's registration changed: %q, %v", after, err)
	}
	if _, err := os.Stat(filepath.Join(other, "app.txt")); err != nil {
		t.Fatal(err)
	}
	checkRegistered(t, w.repo, a.Path, true)
	if st, err = w.host.LocalStatus(t.Context(), a.Path); err != nil {
		t.Fatal(err)
	}
	if res, err := w.svc.RemoveCheckout(t.Context(), st, true, false, nil, nil); err != nil || !res.Removed || !res.BranchDeleted {
		t.Fatalf("the original: %+v, %v", res, err)
	}
	checkRegistered(t, w.repo, a.Path, false)
}
