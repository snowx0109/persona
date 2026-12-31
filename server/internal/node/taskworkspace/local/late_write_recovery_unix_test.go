//go:build linux || darwin

package local

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/nwverse/persona/server/internal/node/taskworkspace/local/managedworkspace"
	repository "github.com/nwverse/persona/server/internal/repositorywire"
	"github.com/nwverse/persona/server/internal/taskworkspace"
)

// strandCheckout leaves the checkout at its sibling name, where nothing can move it back until the returned function
// runs: its folder takes no new entry.
func strandCheckout(t *testing.T, checkout string) func() {
	t.Helper()
	if os.Geteuid() == 0 {
		t.Skip("root ignores directory permissions")
	}
	parent := filepath.Dir(checkout)
	unblock := func() {
		if err := os.Chmod(parent, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	t.Cleanup(func() { _ = os.Chmod(parent, 0o700) })
	if err := managedworkspace.RemoveAside(t.Context(), checkout, func(context.Context, string) string {
		if err := os.Chmod(parent, 0o500); err != nil {
			t.Fatal(err)
		}
		return "worktree_dirty"
	}, nil); err == nil {
		t.Fatal("removed")
	}
	if !StoragePathMissing(checkout) {
		t.Fatal("the checkout moved back")
	}
	return unblock
}

func wantBranch(t *testing.T, common, branch string) {
	t.Helper()
	workspaceGit(t, common, "rev-parse", "--verify", "refs/heads/"+branch)
}

// A checkout that is missing only because it could not move back is not an externally removed one.
func TestReclaimWaitsForAStrandedCheckout(t *testing.T) {
	s, repo, ready, req := reclaimLocalFixture(t)
	r := ready.Repositories[0]
	unblock := strandCheckout(t, r.Path)
	req.Reclaim = &taskworkspace.ReclaimRequest{Attempt: 1}
	got := reclaimCall(t, s, taskworkspace.ReclaimMethod, req)
	if got.Error == nil || got.Error.Code != "cleanup_failed" || got.State == "removed" || got.Repositories[0].Removed || got.Cleanup != nil {
		t.Fatalf("state=%s error=%+v cleanup=%+v", got.State, got.Error, got.Cleanup)
	}
	wantBranch(t, repo, r.TaskBranch)

	unblock()
	req.Reclaim.Attempt++
	if got = reclaimCall(t, s, taskworkspace.ReclaimMethod, req); got.Error != nil || got.State != "removed" {
		t.Fatalf("after the recovery: %+v", got.Error)
	}
	checkRegistered(t, repo, r.Path, false)
}

func TestAbortedSelectionWaitsForAStrandedCheckout(t *testing.T) {
	s, repo, ready, req := reclaimLocalFixture(t)
	checkout := ready.Repositories[0].Path
	req.Reclaim = &taskworkspace.ReclaimRequest{Targets: []repository.StorageTarget{CheckoutStorageTarget(&ready, &ready.Repositories[0])}}
	preview := reclaimCall(t, s, taskworkspace.ReclaimPreviewMethod, req)
	req.Reclaim.Targets[0] = preview.StoragePreview[0].StorageTarget
	req.Reclaim.Attempt = 1
	unblock := func() {}
	s.host = &lateHost{at: 4, write: func() {
		if err := os.WriteFile(filepath.Join(movedAside(t, checkout), "late.txt"), []byte("late work\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chmod(filepath.Dir(checkout), 0o500); err != nil {
			t.Fatal(err)
		}
		unblock = func() { _ = os.Chmod(filepath.Dir(checkout), 0o700) }
		t.Cleanup(unblock)
	}}
	if got := reclaimCall(t, s, taskworkspace.ReclaimSelectedMethod, req); got.Error == nil || !StoragePathMissing(checkout) {
		t.Fatalf("the checkout is not stranded: %+v", got.Error)
	}
	req.Reclaim.Attempt++
	req.Reclaim.Abort = true
	got := reclaimCall(t, s, taskworkspace.ReclaimSelectedMethod, req)
	if got.Repositories[0].Removed || len(got.StorageRemovals) != 1 || got.StorageRemovals[0].Removed {
		t.Fatalf("settled as removed: %+v", got.StorageRemovals)
	}
	unblock()
	if got = reclaimCall(t, s, "inspect", req); got.Error != nil {
		t.Fatalf("inspect: %+v", got.Error)
	}
	checkKept(t, repo, checkout, "late.txt")
}

func movedAside(t *testing.T, checkout string) string {
	t.Helper()
	moved, err := filepath.Glob(filepath.Join(filepath.Dir(checkout), ".persona-rm-*"))
	if err != nil || len(moved) != 1 {
		t.Fatalf("moved checkouts: %v, %v", moved, err)
	}
	return moved[0]
}

func TestCleanupWaitsForAStrandedCheckout(t *testing.T) {
	for _, force := range []bool{false, true} {
		t.Run(map[bool]string{false: "checked", true: "forced"}[force], func(t *testing.T) {
			home := workspaceTemp(t)
			s := testService(&Service{home: home, dir: filepath.Join(home, ".persona")})
			s.host = reclaimHost{}
			plan := workspacePlan(t, home, repository.LayoutContainer, workspaceRemote(t, "main"), workspaceRemote(t, "main"))
			req := taskworkspace.Request{WorkspaceID: "ws_late", OperationID: "op_late", Plan: plan}
			ready := reclaimCall(t, s, "prepare", req)
			if ready.State != "ready" {
				t.Fatalf("prepare: %+v", ready.Error)
			}
			last := ready.Repositories[1]
			// The first cleanup stops half way, so that the next one settles what is missing.
			t.Run("late", func(t *testing.T) {
				gitWritingOnce(t, "worktree remove", filepath.Join(last.Path, "late.txt"))
				if got := reclaimCall(t, s, "cleanup", req); got.Error == nil || got.Cleanup == nil {
					t.Fatalf("cleanup: %+v", got.Error)
				}
			})
			unblock := strandCheckout(t, last.Path)
			req.DeleteBranch, req.Force = true, force
			got := reclaimCall(t, s, "cleanup", req)
			if got.Error == nil || got.State == "removed" || got.Repositories[1].Removed || got.Repositories[1].BranchDeleted {
				t.Fatalf("cleaned up without the files: %+v", got)
			}
			wantBranch(t, last.CommonDir, last.TaskBranch)
			unblock()
			if err := managedworkspace.RestoreInterruptedRemoval(last.Path); err != nil {
				t.Fatal(err)
			}
			checkKept(t, last.CommonDir, last.Path, "late.txt")
		})
	}
}

func TestWorktreeReclaimsStopAtAStrandedCheckout(t *testing.T) {
	w := reclaimFixture(t)
	checkout := filepath.Join(mkdir(t, filepath.Join(w.home, ".herdr", "worktrees", "proj")), "task-late")
	runPullGit(t, w.repo, "worktree", "add", "-b", "task/todo_late", checkout)
	unblock := strandCheckout(t, checkout)
	if res, err := w.svc.WorktreeReclaim(t.Context(), checkout, "task/todo_late"); err == nil || res.Removed || reclaimRefusalCode(err) != reclaimFailed {
		t.Fatalf("%+v, %v", res, err)
	}
	res, err := w.svc.ReclaimOwnedWorktree(t.Context(), repository.ReclaimOwnedWorktreeRequest{
		Target: repository.StorageTarget{Kind: repository.StorageOwnedWorktree}, Path: checkout,
	})
	if err != nil || res.Removed || res.SkipReason != "cleanup_failed" {
		t.Fatalf("%+v, %v", res, err)
	}
	unblock()
	if err := managedworkspace.RestoreInterruptedRemoval(checkout); err != nil {
		t.Fatal(err)
	}
	checkRegistered(t, w.repo, checkout, true)
}
