//go:build linux || darwin

package managedworkspace

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func lateGit(ctx context.Context, dir string, args ...string) (string, error) {
	out, err := exec.CommandContext(ctx, "git", append([]string{"-C", dir}, args...)...).CombinedOutput()
	if err != nil {
		err = errors.New(string(out))
	}
	return string(out), err
}

func lateRepo(t *testing.T) (repo, common, checkout string) {
	t.Helper()
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	repo, checkout = filepath.Join(root, "repo"), filepath.Join(root, "checkout")
	if err := os.Mkdir(repo, 0o700); err != nil {
		t.Fatal(err)
	}
	runGitReclaimTest(t, repo, "init", "-b", "main")
	putFile(t, filepath.Join(repo, ".gitignore"), "*.log\n")
	putFile(t, filepath.Join(repo, "file.txt"), "base\n")
	runGitReclaimTest(t, repo, "add", ".")
	runGitReclaimTest(t, repo, "-c", "user.name=Example", "-c", "user.email=me@example.com", "commit", "-m", "Initial")
	runGitReclaimTest(t, repo, "worktree", "add", "-b", "task", checkout)
	return repo, filepath.Join(repo, ".git"), checkout
}

func putFile(t *testing.T, file, content string) {
	t.Helper()
	if err := errors.Join(os.MkdirAll(filepath.Dir(file), 0o700), os.WriteFile(file, []byte(content), 0o600)); err != nil {
		t.Fatal(err)
	}
}

func wantFile(t *testing.T, file, content string) {
	t.Helper()
	if data, err := os.ReadFile(file); err != nil || string(data) != content {
		t.Fatalf("%s = %q, %v; want %q", file, data, err, content)
	}
}

// wantOnlyRegistered wants one linked worktree, at path ("" for none), neither locked nor missing.
func wantOnlyRegistered(t *testing.T, repo, path string) {
	t.Helper()
	out, err := lateGit(t.Context(), repo, "worktree", "list", "--porcelain")
	if err != nil {
		t.Fatal(err)
	}
	linked := []string(nil)
	for line := range strings.SplitSeq(out, "\n") {
		if at, ok := strings.CutPrefix(line, "worktree "); ok && at != repo {
			linked = append(linked, at)
		}
	}
	if strings.Join(linked, " ") != path || strings.Contains(out, "\nlocked") || strings.Contains(out, "\nprunable") {
		t.Fatalf("want %q registered:\n%s", path, out)
	}
	if path == "" {
		return
	}
	if out, err := lateGit(t.Context(), path, "status", "--porcelain", "--untracked-files=no"); err != nil {
		t.Fatalf("the kept checkout does not work: %s", out)
	}
}

func unchangedSince(t *testing.T, checkout string) Rescan {
	t.Helper()
	rescan, code := UnchangedSince(t.Context(), checkout)
	if code != "" {
		t.Fatal(code)
	}
	return rescan
}

func TestRemoveCheckoutRefusesEveryKindOfLateChange(t *testing.T) {
	for name, tt := range map[string]struct{ file, code string }{
		"tracked file":           {"file.txt", "worktree_dirty"},
		"new file":               {"a/b/new.txt", "worktree_dirty"},
		"new ignored file":       {"a/b/new.log", "worktree_ignored_files"},
		"edited ignored file":    {"seen.log", "worktree_ignored_files"},
		"file in ignored repo":   {"nested.log/new", "worktree_ignored_files"},
		"hidden by the index":    {"hidden.txt", "worktree_ignored_files"},
		"private git exclusions": {"private/new", "worktree_ignored_files"},
	} {
		t.Run(name, func(t *testing.T) {
			repo, common, checkout := lateRepo(t)
			putFile(t, filepath.Join(common, "info", "exclude"), "private/\n")
			putFile(t, filepath.Join(checkout, "seen.log"), "seen\n")
			runGitReclaimTest(t, checkout, "init", "nested.log")
			putFile(t, filepath.Join(checkout, "hidden.txt"), "hidden\n")
			runGitReclaimTest(t, checkout, "add", "hidden.txt")
			runGitReclaimTest(t, checkout, "-c", "user.name=Example", "-c", "user.email=me@example.com", "commit", "-m", "Hidden")
			runGitReclaimTest(t, checkout, "update-index", "--assume-unchanged", "hidden.txt")

			rescan := unchangedSince(t, checkout)
			putFile(t, filepath.Join(checkout, tt.file), "late work\n")
			err := RemoveCheckout(t.Context(), common, checkout, rescan, lateGit)
			changed := (*ChangedCheckoutError)(nil)
			if !errors.As(err, &changed) || changed.code != tt.code {
				t.Fatalf("err = %v, want %s", err, tt.code)
			}
			wantFile(t, filepath.Join(checkout, tt.file), "late work\n")
			wantOnlyRegistered(t, repo, checkout)
		})
	}
}

func TestRemoveCheckoutTakesFilesSeenByTheScan(t *testing.T) {
	repo, common, checkout := lateRepo(t)
	putFile(t, filepath.Join(checkout, "seen.log"), "seen\n")
	putFile(t, filepath.Join(checkout, "deleted.log"), "seen\n")
	rescan := unchangedSince(t, checkout)
	if err := os.Remove(filepath.Join(checkout, "deleted.log")); err != nil {
		t.Fatal(err)
	}
	if err := RemoveCheckout(t.Context(), common, checkout, rescan, lateGit); err != nil {
		t.Fatal(err)
	}
	wantOnlyRegistered(t, repo, "")
}

// A process that was inside before the move still reaches the files. The rescan sees what it wrote.
func TestRescanSeesWritesThroughAnOpenDirectory(t *testing.T) {
	repo, common, checkout := lateRepo(t)
	inside, err := os.OpenRoot(checkout)
	if err != nil {
		t.Fatal(err)
	}
	defer inside.Close()
	rescan := unchangedSince(t, checkout)
	err = RemoveCheckout(t.Context(), common, checkout, func(ctx context.Context, at string) string {
		if err := inside.WriteFile("late.log", []byte("late work\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		return rescan(ctx, at)
	}, lateGit)
	if !errors.As(err, new(*ChangedCheckoutError)) {
		t.Fatal(err)
	}
	wantFile(t, filepath.Join(checkout, "late.log"), "late work\n")
	wantOnlyRegistered(t, repo, checkout)
}

func TestKeptCheckoutWhoseOriginalPathWasRecreated(t *testing.T) {
	for _, tt := range []struct {
		name  string
		empty bool
	}{{"empty", true}, {"with content", false}} {
		t.Run(tt.name, func(t *testing.T) {
			repo, common, checkout := lateRepo(t)
			putFile(t, filepath.Join(checkout, "work.txt"), "in the checkout\n")
			err := RemoveCheckout(t.Context(), common, checkout, func(context.Context, string) string {
				if err := os.Mkdir(checkout, 0o700); err != nil {
					t.Fatal(err)
				}
				if !tt.empty {
					putFile(t, filepath.Join(checkout, "work.txt"), "at the old path\n")
				}
				return "worktree_dirty"
			}, lateGit)
			stranded := (*StrandedCheckoutError)(nil)
			if !errors.As(err, new(*ChangedCheckoutError)) || errors.As(err, &stranded) == tt.empty {
				t.Fatal(err)
			}
			if !tt.empty {
				wantFile(t, filepath.Join(checkout, "work.txt"), "at the old path\n")
				wantFile(t, filepath.Join(stranded.path, "work.txt"), "in the checkout\n")
				wantLocked(t, repo, filepath.Join(common, "worktrees", "checkout"))
				// Neither a retry nor a recovery replaces what is at the original path.
				if err := RemoveCheckout(t.Context(), common, checkout, func(context.Context, string) string { return "" }, lateGit); err == nil {
					t.Fatal("removed a directory that is not the checkout")
				}
				if err := RestoreInterruptedRemoval(checkout); !errors.As(err, new(*StrandedCheckoutError)) {
					t.Fatal(err)
				}
				wantFile(t, filepath.Join(checkout, "work.txt"), "at the old path\n")
				if err := os.RemoveAll(checkout); err != nil {
					t.Fatal(err)
				}
				if err := RestoreInterruptedRemoval(checkout); err != nil {
					t.Fatal(err)
				}
			}
			wantFile(t, filepath.Join(checkout, "work.txt"), "in the checkout\n")
			wantOnlyRegistered(t, repo, checkout)
		})
	}
}

func TestInterruptedRemovalIsRecoverableAtEveryStep(t *testing.T) {
	steps := map[string]func(l checkoutLink, checkout, aside string) error{
		"locked": func(l checkoutLink, _, _ string) error { return l.lock() },
		"renamed": func(l checkoutLink, checkout, aside string) error {
			return errors.Join(l.lock(), os.Rename(checkout, aside))
		},
		"registered": func(l checkoutLink, checkout, aside string) error {
			return errors.Join(l.lock(), os.Rename(checkout, aside), l.register(filepath.Base(aside)))
		},
		"moved": func(l checkoutLink, checkout, aside string) error { return l.move(t.Context(), checkout, aside) },
		"locked again": func(l checkoutLink, checkout, aside string) error {
			return errors.Join(l.move(t.Context(), checkout, aside), l.lock())
		},
		"moved back": func(l checkoutLink, checkout, aside string) error {
			return errors.Join(l.move(t.Context(), checkout, aside), l.lock(), os.Rename(aside, checkout))
		},
	}
	for name, stop := range steps {
		t.Run(name, func(t *testing.T) {
			repo, _, checkout := lateRepo(t)
			putFile(t, filepath.Join(checkout, "work.txt"), "work\n")
			link, err := readCheckoutLink(checkout)
			if err != nil {
				t.Fatal(err)
			}
			if err := stop(link, checkout, asidePath(checkout)); err != nil {
				t.Fatal(err)
			}
			// Another request may prune the repository before the recovery.
			runGitReclaimTest(t, repo, "worktree", "prune", "--expire=now")
			if err := RestoreInterruptedRemoval(checkout); err != nil {
				t.Fatal(err)
			}
			wantFile(t, filepath.Join(checkout, "work.txt"), "work\n")
			wantOnlyRegistered(t, repo, checkout)
		})
	}
}

func TestRemoveAsideLeavesWhatItMustNotTouch(t *testing.T) {
	repo, common, checkout := lateRepo(t)
	allow := func(context.Context, string) string { return "" }
	if err := RemoveCheckout(t.Context(), common, checkout, nil, lateGit); err == nil {
		t.Fatal("removed without an inspection")
	}
	if err := RemoveCheckout(t.Context(), common, repo, allow, lateGit); err == nil {
		t.Fatal("removed the main checkout")
	}
	runGitReclaimTest(t, repo, "worktree", "lock", "--reason", "mine", checkout)
	if err := RemoveCheckout(t.Context(), common, checkout, allow, lateGit); err == nil {
		t.Fatal("removed a locked worktree")
	}
	if err := RestoreInterruptedRemoval(checkout); err != nil {
		t.Fatal(err)
	}
	if reason, err := os.ReadFile(filepath.Join(common, "worktrees", "checkout", "locked")); err != nil || strings.TrimSpace(string(reason)) != "mine" {
		t.Fatalf("the user's lock is gone: %q, %v", reason, err)
	}
	runGitReclaimTest(t, repo, "worktree", "unlock", checkout)

	// The caller gives up while the checkout is aside. It still goes back.
	ctx, cancel := context.WithCancel(t.Context())
	if err := RemoveCheckout(ctx, common, checkout, func(context.Context, string) string { cancel(); return "" }, lateGit); err == nil {
		t.Fatal("removed after the request was canceled")
	}
	wantOnlyRegistered(t, repo, checkout)
	wantFile(t, filepath.Join(checkout, "file.txt"), "base\n")

	putFile(t, filepath.Join(asidePath(checkout), "other"), "someone's\n")
	if err := RemoveCheckout(t.Context(), common, checkout, allow, lateGit); err == nil {
		t.Fatal("replaced a directory at the sibling name")
	}
	wantFile(t, filepath.Join(asidePath(checkout), "other"), "someone's\n")
	wantOnlyRegistered(t, repo, checkout)
}

func TestMovedRegistrationKeepsItsSpelling(t *testing.T) {
	for _, tt := range []struct{ was, want string }{
		{"/alias/checkouts/task/.git", "/alias/checkouts/moved/.git\n"},
		{"../../../../checkouts/task/.git", "../../../../checkouts/moved/.git\n"},
	} {
		link := checkoutLink{admin: t.TempDir(), gitdir: tt.was}
		if err := link.register("moved"); err != nil {
			t.Fatal(err)
		}
		wantFile(t, filepath.Join(link.admin, "gitdir"), tt.want)
	}
}
