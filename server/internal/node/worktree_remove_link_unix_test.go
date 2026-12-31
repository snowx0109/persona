//go:build linux || darwin

package node

import (
	"os"
	"path/filepath"
	"testing"

	localws "github.com/nwverse/persona/server/internal/node/taskworkspace/local"
)

// A request names the directory to delete. A link to a clean worktree is not that directory, confirmed by the user or
// not, however its path is spelled: nothing behind it changes. The same worktree still goes by a path whose parent is a
// link, as /tmp is on macOS.
func TestWorktreeRemoveRefusesALinkToAWorktree(t *testing.T) {
	for _, force := range []bool{false, true} {
		name := "unforced"
		if force {
			name = "forced"
		}
		t.Run(name, func(t *testing.T) {
			w := worktreeNode(t)
			a, err := w.n.worktreeAdd(t.Context(), "", w.repo, "", "linked")
			if err != nil {
				t.Fatal(err)
			}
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
			forward, back := gitLinks(t, a.Path)
			for _, path := range []string{outside, outside + "/", outside + "/.", beside, chained, filepath.Join(parent, "beside")} {
				_, err := request(t, w.n, "worktree.remove", map[string]any{"path": path, "delete_branch": true, "force": force})
				if refusalCode(err) != "not_our_worktree" {
					t.Fatalf("remove %s: %v", path, err)
				}
				if f, b := gitLinks(t, a.Path); f != forward || b != back {
					t.Fatalf("remove %s changed the registration: %s, %s", path, f, b)
				}
				if data, err := os.ReadFile(filepath.Join(a.Path, "app.txt")); err != nil || string(data) != "one\n" {
					t.Fatalf("remove %s changed the worktree: %q %v", path, data, err)
				}
				if st, err := os.Lstat(filepath.Clean(path)); err != nil || st.Mode()&os.ModeSymlink == 0 {
					t.Fatalf("remove %s took the link: %v", path, err)
				}
				if !localws.BranchExists(t.Context(), w.repo, a.Branch) {
					t.Fatalf("remove %s took the branch", path)
				}
			}

			out, err := request(t, w.n, "worktree.remove",
				map[string]any{"path": filepath.Join(parent, filepath.Base(a.Path)), "delete_branch": true, "force": force})
			if err != nil || out["removed"] != true || out["branch_deleted"] != true {
				t.Fatalf("remove through a linked parent: %+v %v", out, err)
			}
			if _, err := os.Lstat(a.Path); !os.IsNotExist(err) {
				t.Fatalf("the worktree is still there: %v", err)
			}
		})
	}
}
