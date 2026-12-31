package managedworkspace

import (
	"context"
	"errors"
	"os"
)

// ForceRemoveCheckout removes a registered worktree with everything in it and
// verifies the checkout is gone.
func ForceRemoveCheckout(ctx context.Context, common, path string, git func(context.Context, string, ...string) (string, error)) error {
	if _, err := git(ctx, common, "worktree", "remove", "--force", "--", path); err != nil {
		return err
	}
	return checkoutGone(path)
}

// RemoveCheckout removes a registered worktree that rescan still allows to go
// (RemoveAside) and verifies the checkout is gone. Git repeats its own check for
// changes, locks and submodules before deleting.
func RemoveCheckout(ctx context.Context, common, path string, rescan Rescan, git func(context.Context, string, ...string) (string, error)) error {
	if err := RemoveAside(ctx, path, rescan, func(ctx context.Context, checkout string) error {
		_, err := git(ctx, common, "-c", "status.showUntrackedFiles=normal", "worktree", "remove", "--", checkout)
		return err
	}); err != nil {
		return err
	}
	return checkoutGone(path)
}

func checkoutGone(path string) error {
	if _, err := os.Lstat(path); !errors.Is(err, os.ErrNotExist) {
		return errors.New("something is at the path of the removed checkout")
	}
	return nil
}

// DeleteTaskBranch removes the task branch after its worktree is gone. A
// non-force deletion requires the inspected tip and a branch free for removal.
func DeleteTaskBranch(ctx context.Context, common, branch, inspectedTip string, force bool, git func(context.Context, string, ...string) (string, error)) string {
	ref := "refs/heads/" + branch
	tip, err := RefTip(ctx, common, ref)
	if err != nil {
		return "inspection_failed"
	}
	if tip == "" {
		return ""
	}
	args := []string{"branch", "-D", "--", branch}
	if !force {
		if tip != inspectedTip {
			return "worktree_unmerged"
		}
		busy, err := BranchInUse(ctx, common, ref)
		if err != nil {
			return "inspection_failed"
		}
		if busy {
			return "worktree_in_use"
		}
		// update-ref checks the expected tip atomically.
		args = []string{"update-ref", "--no-deref", "-d", ref, tip}
	}
	if _, err := git(ctx, common, args...); err != nil {
		return "cleanup_failed"
	}
	return ""
}
