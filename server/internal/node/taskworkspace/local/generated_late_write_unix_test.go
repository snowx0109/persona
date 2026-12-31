//go:build linux || darwin

package local

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	repository "github.com/nwverse/persona/server/internal/repositorywire"
	"github.com/nwverse/persona/server/internal/taskworkspace"
)

const (
	generatedRules = "dist/\nnode_modules/\n"
	seenOutput     = "dist/app.js"
	writtenNotes   = "dist/notes.html"
)

// lateOutputs are the files a reclaim may take along when its first scan saw them, written after that scan.
var lateOutputs = map[string]string{"new": writtenNotes, "changed": seenOutput}

func writeOutput(t *testing.T, checkout string) {
	t.Helper()
	mkdir(t, filepath.Join(checkout, "dist"))
	if err := os.WriteFile(filepath.Join(checkout, seenOutput), []byte("built\n"), 0o600); err != nil {
		t.Fatal(err)
	}
}

func ignoreOutput(t *testing.T, common string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(mkdir(t, filepath.Join(common, "info")), "exclude"), []byte(generatedRules), 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestReclaimKeepsOutputWrittenAfterTheFirstScan(t *testing.T) {
	for name, rel := range lateOutputs {
		// The first check precedes the first scan, the second follows it and the third directly precedes the removal.
		for at, code := range map[int]string{2: "worktree_ignored_files", 3: "cleanup_failed", 4: "cleanup_failed"} {
			t.Run(name+map[int]string{2: " between the scans", 3: " after the scans", 4: " in the moved checkout"}[at], func(t *testing.T) {
				s, repo, ready, req := reclaimLocalFixture(t)
				ignoreOutput(t, filepath.Join(repo, ".git"))
				checkout := ready.Repositories[0].Path
				writeOutput(t, checkout)
				h := &lateHost{at: at}
				h.write = func() {
					if at == 4 {
						writeLate(t, movedAside(t, checkout), rel)
					} else {
						writeLate(t, checkout, rel)
					}
				}
				s.host = h
				req.Reclaim = &taskworkspace.ReclaimRequest{Attempt: 1}
				got := reclaimCall(t, s, taskworkspace.ReclaimMethod, req)
				if h.calls < h.at || got.Error == nil || got.Error.Code != code || got.Repositories[0].Removed {
					t.Fatalf("calls=%d state=%s error=%+v", h.calls, got.State, got.Error)
				}
				checkKept(t, repo, checkout, rel)
			})
		}
	}
	t.Run("unchanged", func(t *testing.T) {
		s, repo, ready, req := reclaimLocalFixture(t)
		ignoreOutput(t, filepath.Join(repo, ".git"))
		checkout := ready.Repositories[0].Path
		writeOutput(t, checkout)
		// Output that goes away in between is no reason to keep the rest.
		h := &lateHost{at: 2, write: func() {
			if err := os.Remove(filepath.Join(checkout, writtenNotes)); err != nil {
				t.Fatal(err)
			}
		}}
		writeLate(t, checkout, writtenNotes)
		s.host = h
		req.Reclaim = &taskworkspace.ReclaimRequest{Attempt: 1}
		if got := reclaimCall(t, s, taskworkspace.ReclaimMethod, req); got.Error != nil || got.State != "removed" {
			t.Fatalf("error=%+v", got.Error)
		}
		checkRegistered(t, repo, checkout, false)
	})
}

func TestSelectedReclaimKeepsOutputWrittenAfterTheFirstScan(t *testing.T) {
	for name, rel := range lateOutputs {
		for at, code := range map[int]string{2: "ignored_files", 3: "cleanup_failed", 0: ""} {
			if at == 0 && name != "new" {
				continue
			}
			t.Run(name+map[int]string{2: " between the scans", 3: " after the scans", 0: " never"}[at], func(t *testing.T) {
				s, repo, ready, req := reclaimLocalFixture(t)
				ignoreOutput(t, filepath.Join(repo, ".git"))
				checkout := ready.Repositories[0].Path
				writeOutput(t, checkout)
				req.Reclaim = &taskworkspace.ReclaimRequest{Targets: []repository.StorageTarget{CheckoutStorageTarget(&ready, &ready.Repositories[0])}}
				preview := reclaimCall(t, s, taskworkspace.ReclaimPreviewMethod, req)
				if len(preview.StoragePreview) != 1 || preview.StoragePreview[0].SkipReason != "" {
					t.Fatalf("preview: %+v", preview.StoragePreview)
				}
				req.Reclaim.Targets[0] = preview.StoragePreview[0].StorageTarget
				req.Reclaim.Attempt = 1
				h := &lateHost{at: at, write: func() { writeLate(t, checkout, rel) }}
				s.host = h
				got := reclaimCall(t, s, taskworkspace.ReclaimSelectedMethod, req)
				if h.calls < h.at || len(got.StorageRemovals) != 1 || got.StorageRemovals[0].SkipReason != code || got.Repositories[0].Removed != (at == 0) {
					t.Fatalf("calls=%d removals=%+v error=%+v", h.calls, got.StorageRemovals, got.Error)
				}
				if at == 0 {
					checkRegistered(t, repo, checkout, false)
					return
				}
				checkKept(t, repo, checkout, rel)
			})
		}
	}
}

func TestWorktreeReclaimsKeepOutputWrittenAfterTheFirstScan(t *testing.T) {
	for name, rel := range map[string]string{"new": writtenNotes, "changed": seenOutput, "unchanged": ""} {
		for _, owned := range []bool{false, true} {
			t.Run(name+map[bool]string{false: " task", true: " owned"}[owned], func(t *testing.T) {
				w := reclaimFixture(t)
				ignoreOutput(t, filepath.Join(w.repo, ".git"))
				checkout, branch := filepath.Join(mkdir(t, filepath.Join(w.home, ".herdr", "worktrees", "proj")), "persona-late"), "persona/late"
				runPullGit(t, w.repo, "worktree", "add", "-b", branch, checkout)
				if !owned {
					a := taskWorktree(t, w, "todo_late")
					checkout, branch = a.Path, a.Branch
				}
				writeOutput(t, checkout)
				calls, at := 0, map[bool]int{false: 1, true: 2}[owned]
				w.host.processBusy = func(context.Context, string) (bool, error) {
					if calls++; calls == at && rel != "" {
						writeLate(t, checkout, rel)
					}
					return false, nil
				}
				removed := false
				if owned {
					res, err := w.svc.ReclaimOwnedWorktree(t.Context(), repository.ReclaimOwnedWorktreeRequest{
						Target: repository.StorageTarget{Kind: repository.StorageOwnedWorktree}, Path: checkout,
					})
					if err != nil {
						t.Fatal(err)
					}
					removed = res.Removed
				} else {
					res, err := w.svc.WorktreeReclaim(t.Context(), checkout, branch)
					if (err == nil) != (rel == "") {
						t.Fatal(err)
					}
					removed = res.Removed
				}
				if calls < at || removed != (rel == "") {
					t.Fatalf("calls=%d removed=%t", calls, removed)
				}
				if removed {
					checkRegistered(t, w.repo, checkout, false)
					return
				}
				checkKept(t, w.repo, checkout, rel)
			})
		}
	}
}
