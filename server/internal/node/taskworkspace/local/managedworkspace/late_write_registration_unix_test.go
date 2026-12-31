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

func allowRemoval(context.Context, string) string { return "" }

// registrationState is everything a refusal must leave alone in the original's administration directory.
func registrationState(t *testing.T, admin string) string {
	t.Helper()
	gitdir, err := os.ReadFile(filepath.Join(admin, "gitdir"))
	if err != nil {
		t.Fatal(err)
	}
	entries, err := os.ReadDir(admin)
	if err != nil {
		t.Fatal(err)
	}
	names := []string{string(gitdir)}
	for _, entry := range entries {
		names = append(names, entry.Name())
	}
	return strings.Join(names, " ")
}

func copyTree(t *testing.T, from, to string) {
	t.Helper()
	if err := os.CopyFS(to, os.DirFS(from)); err != nil {
		t.Fatal(err)
	}
}

func lockedForMove(admin string) error {
	return checkoutLink{admin: admin}.lock()
}

// Only the directory the repository registers may go. Refusing any other leaves the registered one alone.
func TestRemovalRefusesWhatTheRepositoryDoesNotRegister(t *testing.T) {
	for name, build := range map[string]func(t *testing.T, repo, checkout string) string{
		"copy": func(t *testing.T, _, checkout string) string {
			other := filepath.Join(filepath.Dir(checkout), "copy")
			copyTree(t, checkout, other)
			return other
		},
		"copy with the same name": func(t *testing.T, _, checkout string) string {
			other := filepath.Join(t.TempDir(), filepath.Base(checkout))
			copyTree(t, checkout, other)
			return other
		},
		"linked checkout": func(t *testing.T, _, checkout string) string {
			other := filepath.Join(filepath.Dir(checkout), "link")
			if err := os.Symlink(checkout, other); err != nil {
				t.Fatal(err)
			}
			return other
		},
		"linked .git file": func(t *testing.T, _, checkout string) string {
			other := filepath.Join(filepath.Dir(checkout), "other")
			putFile(t, filepath.Join(other, "file.txt"), "base\n")
			if err := os.Symlink(filepath.Join(checkout, ".git"), filepath.Join(other, ".git")); err != nil {
				t.Fatal(err)
			}
			return other
		},
		"linked administration directory": func(t *testing.T, repo, checkout string) string {
			other := filepath.Join(filepath.Dir(checkout), "other")
			copyTree(t, checkout, other)
			admin := filepath.Join(repo, ".git", "worktrees", "other")
			if err := os.Symlink("checkout", admin); err != nil {
				t.Fatal(err)
			}
			putFile(t, filepath.Join(other, ".git"), "gitdir: "+admin+"\n")
			return other
		},
	} {
		t.Run(name, func(t *testing.T) {
			repo, common, checkout := lateRepo(t)
			other := build(t, repo, checkout)
			admin := filepath.Join(common, "worktrees", "checkout")
			before := registrationState(t, admin)
			if err := RemoveCheckout(t.Context(), common, other, allowRemoval, lateGit); err == nil {
				t.Error("removed a directory the repository does not register")
			}
			if err := RestoreInterruptedRemoval(other); err != nil {
				t.Error(err)
			}
			if after := registrationState(t, admin); after != before {
				t.Fatalf("the original's registration changed: %q, was %q", after, before)
			}
			wantFile(t, filepath.Join(other, "file.txt"), "base\n")

			// A lock the original's own removal holds is not the other directory's to release.
			if err := lockedForMove(admin); err != nil {
				t.Fatal(err)
			}
			before = registrationState(t, admin)
			if err := RestoreInterruptedRemoval(other); err != nil {
				t.Error(err)
			}
			if after := registrationState(t, admin); after != before {
				t.Fatalf("the original lost its lock: %q, was %q", after, before)
			}
			if err := RestoreInterruptedRemoval(checkout); err != nil {
				t.Fatal(err)
			}

			if err := errors.Join(os.RemoveAll(other), os.RemoveAll(filepath.Join(common, "worktrees", "other"))); err != nil {
				t.Fatal(err)
			}
			wantOnlyRegistered(t, repo, checkout)
			if err := RemoveCheckout(t.Context(), common, checkout, allowRemoval, lateGit); err != nil {
				t.Fatalf("the original can no longer be removed: %v", err)
			}
			wantOnlyRegistered(t, repo, "")
		})
	}
}

// A linked .git or administration directory is refused even where it leads to the right registration.
func TestRemovalRefusesLinkedMetadataOfTheCheckoutItself(t *testing.T) {
	for _, name := range []string{".git file", "administration directory"} {
		t.Run(name, func(t *testing.T) {
			_, common, checkout := lateRepo(t)
			linked := filepath.Join(checkout, ".git")
			if name != ".git file" {
				linked = filepath.Join(common, "worktrees", "checkout")
			}
			moved := filepath.Join(t.TempDir(), "moved")
			if err := errors.Join(os.Rename(linked, moved), os.Symlink(moved, linked)); err != nil {
				t.Fatal(err)
			}
			if err := RemoveCheckout(t.Context(), common, checkout, allowRemoval, lateGit); err == nil {
				t.Fatal("removed through a link")
			}
			wantFile(t, filepath.Join(checkout, "file.txt"), "base\n")
			if _, err := os.Lstat(filepath.Join(common, "worktrees", "checkout", "locked")); !errors.Is(err, os.ErrNotExist) {
				t.Fatalf("left a lock behind: %v", err)
			}
		})
	}
}

func TestCopyMadeWhileTheRemovalStarts(t *testing.T) {
	repo, common, checkout := lateRepo(t)
	link, err := registeredLink(t.Context(), checkout)
	if err != nil {
		t.Fatal(err)
	}
	// Between the two checks the original moves away and a copy takes its place.
	elsewhere := filepath.Join(filepath.Dir(checkout), "elsewhere")
	runGitReclaimTest(t, repo, "worktree", "move", checkout, elsewhere)
	copyTree(t, elsewhere, checkout)
	admin := filepath.Join(common, "worktrees", "checkout")
	before := registrationState(t, admin)
	if err := link.move(t.Context(), checkout, asidePath(checkout)); !errors.Is(err, errNotRegistered) {
		t.Fatal(err)
	}
	if after := registrationState(t, admin); after != before {
		t.Fatalf("registration changed: %q, was %q", after, before)
	}
	wantOnlyRegistered(t, repo, elsewhere)
}

func TestRemovalAcceptsOtherSpellingsOfTheRegistration(t *testing.T) {
	for _, name := range []string{"relative", "aliased registration", "aliased request", "relative through an alias"} {
		for _, keep := range []bool{true, false} {
			t.Run(name+map[bool]string{true: " kept", false: " removed"}[keep], func(t *testing.T) {
				repo, common, checkout := lateRepo(t)
				admin := filepath.Join(common, "worktrees", "checkout")
				alias := filepath.Join(t.TempDir(), "deeper", "alias")
				if err := errors.Join(os.Mkdir(filepath.Dir(alias), 0o700), os.Symlink(filepath.Dir(repo), alias)); err != nil {
					t.Fatal(err)
				}
				request := checkout
				if strings.HasPrefix(name, "relative") {
					putFile(t, filepath.Join(checkout, ".git"), "gitdir: ../repo/.git/worktrees/checkout\n")
					putFile(t, filepath.Join(admin, "gitdir"), "../../../../checkout/.git\n")
				}
				if name == "aliased registration" {
					putFile(t, filepath.Join(checkout, ".git"), "gitdir: "+filepath.Join(alias, "repo", ".git", "worktrees", "checkout")+"\n")
					putFile(t, filepath.Join(admin, "gitdir"), filepath.Join(alias, "checkout", ".git")+"\n")
				}
				if name == "aliased request" || name == "relative through an alias" {
					request = filepath.Join(alias, "checkout")
				}
				before := registrationState(t, admin)
				if keep {
					err := RemoveAside(t.Context(), request, func(context.Context, string) string { return "worktree_dirty" }, nil)
					if !errors.As(err, new(*ChangedCheckoutError)) {
						t.Fatal(err)
					}
					if err := RestoreInterruptedRemoval(request); err != nil {
						t.Fatal(err)
					}
					if after := registrationState(t, admin); after != before {
						t.Fatalf("registration changed: %q, was %q", after, before)
					}
					wantFile(t, filepath.Join(checkout, "file.txt"), "base\n")
					return
				}
				if err := RemoveAside(t.Context(), request, allowRemoval, func(_ context.Context, at string) error { return os.RemoveAll(at) }); err != nil {
					t.Fatal(err)
				}
			})
		}
	}
}
