//go:build linux || darwin

package local

import (
	"os"
	"path/filepath"
	"testing"
)

// The worktree behind a link is clean and pushed, so nothing but the link keeps it. It still goes by a path whose
// parent is a link, as /tmp is on macOS.
func TestWorktreeReclaimRefusesALinkToAWorktree(t *testing.T) {
	w := reclaimFixture(t)
	a := taskWorktree(t, w, "todo_a")
	links := t.TempDir()
	parent := filepath.Join(links, "checkouts")
	outside := filepath.Join(links, "outside")
	beside := filepath.Join(filepath.Dir(a.Path), "beside")
	chained := filepath.Join(links, "chained")
	for link, target := range map[string]string{parent: filepath.Dir(a.Path), outside: a.Path, beside: a.Path, chained: outside} {
		if err := os.Symlink(target, link); err != nil {
			t.Fatal(err)
		}
	}
	registered := runPullGit(t, w.repo, "worktree", "list", "--porcelain")
	for _, path := range []string{outside, outside + "/", outside + "/.", beside, chained, filepath.Join(parent, "beside")} {
		res, err := w.svc.WorktreeReclaim(t.Context(), path, a.Branch)
		if reclaimRefusalCode(err) != reclaimNotOurs || res.Removed {
			t.Fatalf("reclaim %s: %+v %v", path, res, err)
		}
		if got := runPullGit(t, w.repo, "worktree", "list", "--porcelain"); got != registered {
			t.Fatalf("reclaim %s changed the registration:\n%s", path, got)
		}
		if data, err := os.ReadFile(filepath.Join(a.Path, "app.txt")); err != nil || string(data) != "one\n" {
			t.Fatalf("reclaim %s changed the worktree: %q %v", path, data, err)
		}
		if st, err := os.Lstat(filepath.Clean(path)); err != nil || st.Mode()&os.ModeSymlink == 0 {
			t.Fatalf("reclaim %s took the link: %v", path, err)
		}
	}

	res, err := w.svc.WorktreeReclaim(t.Context(), filepath.Join(parent, filepath.Base(a.Path)), a.Branch)
	if err != nil || !res.Removed || res.Branch != a.Branch {
		t.Fatalf("reclaim through a linked parent: %+v %v", res, err)
	}
	if _, err := os.Lstat(a.Path); !os.IsNotExist(err) {
		t.Fatalf("the worktree is still there: %v", err)
	}
	if !BranchExists(t.Context(), w.repo, a.Branch) {
		t.Fatal("the branch went with the worktree")
	}
}
