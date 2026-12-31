//go:build linux || darwin

package managedworkspace

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// blockRegistration makes the registration unwritable until the returned function runs.
func blockRegistration(t *testing.T, admin string) func() {
	t.Helper()
	blocker := filepath.Join(admin, "gitdir.persona-new")
	putFile(t, filepath.Join(blocker, "in the way"), "")
	return func() {
		if err := os.RemoveAll(blocker); err != nil {
			t.Fatal(err)
		}
	}
}

func wantLocked(t *testing.T, repo, admin string) {
	t.Helper()
	runGitReclaimTest(t, repo, "worktree", "prune", "--expire=now")
	if data, err := os.ReadFile(filepath.Join(admin, "locked")); err != nil || strings.TrimSpace(string(data)) != asideLockReason {
		t.Fatalf("the registration is not protected: %q, %v", data, err)
	}
}

// The way back can stop at each of its steps. The next recovery completes it.
func TestInterruptedWayBackKeepsTheLock(t *testing.T) {
	for _, step := range []string{"the lock", "the directory", "the registration"} {
		for _, cause := range []string{"refused", "failed"} {
			t.Run(step+" after a removal that "+cause, func(t *testing.T) {
				repo, common, checkout := lateRepo(t)
				putFile(t, filepath.Join(checkout, "work.txt"), "work\n")
				admin, parent := filepath.Join(common, "worktrees", "checkout"), filepath.Dir(checkout)
				unblock := func() {}
				block := func() {
					switch step {
					case "the registration":
						unblock = blockRegistration(t, admin)
					default:
						if os.Geteuid() == 0 {
							t.Skip("root ignores directory permissions")
						}
						dir := map[string]string{"the lock": admin, "the directory": parent}[step]
						unblock = func() { _ = os.Chmod(dir, 0o700) }
						t.Cleanup(unblock)
						if err := os.Chmod(dir, 0o500); err != nil {
							t.Fatal(err)
						}
					}
				}
				rescan := func(context.Context, string) string {
					if cause == "failed" {
						return ""
					}
					block()
					return "worktree_dirty"
				}
				err := RemoveAside(t.Context(), checkout, rescan, func(context.Context, string) error { block(); return errors.New("failed") })
				if err == nil {
					t.Fatal("reported a removal")
				}
				at := checkout
				if step != "the registration" {
					at = asidePath(checkout)
					if !errors.As(err, new(*StrandedCheckoutError)) || !RemovalPending(checkout) {
						t.Fatal(err)
					}
				}
				if step != "the lock" {
					wantLocked(t, repo, admin)
				}
				// A recovery that still cannot finish says so and changes nothing.
				if err := RestoreInterruptedRemoval(checkout); err == nil {
					t.Fatal("reported a recovery")
				}
				wantFile(t, filepath.Join(at, "work.txt"), "work\n")
				if err := RemoveAside(t.Context(), checkout, allowRemoval, nil); err == nil {
					t.Fatal("started another removal")
				}
				unblock()
				runGitReclaimTest(t, repo, "worktree", "prune", "--expire=now")
				if err := RestoreInterruptedRemoval(checkout); err != nil {
					t.Fatal(err)
				}
				wantFile(t, filepath.Join(checkout, "work.txt"), "work\n")
				wantOnlyRegistered(t, repo, checkout)
				if RemovalPending(checkout) {
					t.Fatal("still pending")
				}
			})
		}
	}
}

func TestFailedMoveLeavesNothingBehind(t *testing.T) {
	repo, common, checkout := lateRepo(t)
	unblock := blockRegistration(t, filepath.Join(common, "worktrees", "checkout"))
	if err := RemoveCheckout(t.Context(), common, checkout, allowRemoval, lateGit); err == nil {
		t.Fatal("removed without a registration")
	}
	wantOnlyRegistered(t, repo, checkout)
	unblock()
	if err := RemoveCheckout(t.Context(), common, checkout, allowRemoval, lateGit); err != nil {
		t.Fatal(err)
	}
}

// With the files at the sibling name and a copy at the original path, neither is known to be the one to keep.
func TestRecoveryKeepsBothCopies(t *testing.T) {
	repo, common, checkout := lateRepo(t)
	admin, aside := filepath.Join(common, "worktrees", "checkout"), asidePath(checkout)
	if err := errors.Join(lockedForMove(admin), os.Rename(checkout, aside)); err != nil {
		t.Fatal(err)
	}
	copyTree(t, aside, checkout)
	putFile(t, filepath.Join(checkout, "file.txt"), "newer\n")
	before := registrationState(t, admin)
	if err := RestoreInterruptedRemoval(checkout); !errors.As(err, new(*StrandedCheckoutError)) {
		t.Fatal(err)
	}
	if after := registrationState(t, admin); after != before {
		t.Fatalf("registration changed: %q, was %q", after, before)
	}
	wantLocked(t, repo, admin)
	wantFile(t, filepath.Join(aside, "file.txt"), "base\n")
	wantFile(t, filepath.Join(checkout, "file.txt"), "newer\n")
}
