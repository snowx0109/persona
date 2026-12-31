package managedworkspace

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
)

const (
	// Keep the name short: on Windows a longer prefix can push files deep in
	// the checkout past the path length Git accepts.
	asidePrefix = ".persona-rm-"
	// `git worktree prune` drops a registration whose checkout is missing,
	// unless the worktree is locked. The lock covers only the moves.
	asideLockReason = "Persona is moving this checkout"
	// Listing every ignored file of a cold dependency tree is slow.
	hiddenFilesTimeout = time.Minute
)

// removals holds the checkouts this process is removing, so that recovery never
// takes a removal in progress for an interrupted one.
var removals sync.Map

var (
	errNotLinked     = errors.New("not a linked worktree")
	errNotRegistered = errors.New("the repository does not register this directory as its worktree")
)

// Rescan repeats the inspection that allowed an unforced removal, on the
// checkout at the path it has now. It returns a refusal code, "" to go on.
type Rescan func(ctx context.Context, checkout string) string

// ChangedCheckoutError says that the inspection before the deletion no longer
// allowed it.
type ChangedCheckoutError struct{ code string }

func (e *ChangedCheckoutError) Error() string {
	return "the checkout changed while it was being removed (" + e.code + ")"
}

// StrandedCheckoutError says that a kept checkout could not return to its path,
// because something else is there now. Nothing was deleted at either place.
type StrandedCheckoutError struct {
	path string
	err  error
}

func (e *StrandedCheckoutError) Error() string {
	return "the checkout stays at " + e.path + ": " + e.err.Error()
}

func (e *StrandedCheckoutError) Unwrap() error { return e.err }

// checkoutLink is the pair of files that tie a linked worktree to its repository:
// the administration directory the checkout names, and the .git path recorded there.
type checkoutLink struct{ admin, gitdir string }

type hiddenFile struct {
	size  int64
	mtime int64
	kind  fs.FileMode
}

// RemoveAside is the protection every unforced removal of a checkout shares.
// A scan followed by a deletion loses what is written in between, so the
// checkout first moves to a sibling name, is scanned again there, and only then
// is deleted. When the scan refuses or the deletion fails, it moves back.
//
// Once moved, a write through the original path cannot reach the files being
// deleted: it fails, or recreates that path, which nothing here deletes. What
// can still reach them is a process that already holds a working directory or an
// open descriptor inside. Its writes up to the rescan are seen; a write between
// the rescan and the unlink of that file is lost. No portable operation closes
// that remainder. Reclaim narrows it by refusing working directories it can see.
//
// The sibling name keeps the move on one file system and keeps relative links
// between checkout and repository valid. A checkout that cannot be renamed (a
// mount point, or open files on Windows) is refused untouched, and so is a
// directory the repository does not register (CheckRemovable). After a crash the
// files are at the original path or the sibling, and RestoreInterruptedRemoval
// moves them back.
func RemoveAside(ctx context.Context, checkout string, rescan Rescan, remove func(ctx context.Context, checkout string) error) error {
	if rescan == nil {
		return errors.New("an unforced removal needs an inspection to repeat")
	}
	if _, busy := removals.LoadOrStore(checkout, struct{}{}); busy {
		return errors.New("the checkout is already being removed")
	}
	defer removals.Delete(checkout)
	link, err := registeredLink(ctx, checkout)
	if err != nil {
		return err
	}
	aside := asidePath(checkout)
	if err := link.move(ctx, checkout, aside); err != nil {
		return err
	}
	if code := rescan(ctx, aside); code != "" {
		return errors.Join(&ChangedCheckoutError{code: code}, link.moveBack(aside, checkout))
	}
	if err := remove(ctx, aside); err != nil {
		return errors.Join(err, link.moveBack(aside, checkout))
	}
	if _, err := os.Lstat(aside); !errors.Is(err, os.ErrNotExist) {
		return errors.Join(errors.New("the checkout is still there"), link.moveBack(aside, checkout))
	}
	return nil
}

// CheckRemovable verifies that checkout is the directory its repository
// registers, without changing anything. A copy of a worktree carries the
// original's .git file: removing it would rewrite the original's registration.
func CheckRemovable(ctx context.Context, checkout string) error {
	_, err := registeredLink(ctx, checkout)
	return err
}

// RestoreInterruptedRemoval moves a checkout back that a removal left at its
// sibling name when the process stopped. It never replaces anything at checkout,
// and leaves alone a directory the repository does not register there.
func RestoreInterruptedRemoval(checkout string) error {
	if _, busy := removals.LoadOrStore(checkout, struct{}{}); busy {
		return nil
	}
	defer removals.Delete(checkout)
	aside := asidePath(checkout)
	if _, err := os.Lstat(checkout); !errors.Is(err, os.ErrNotExist) {
		link, err := readCheckoutLink(checkout)
		if err != nil || !link.registers(checkout) {
			return nil
		}
		return link.unlock()
	}
	link, err := readCheckoutLink(aside)
	if err != nil || !link.names(aside) && !link.names(checkout) {
		return nil // No leftover, or nothing of ours.
	}
	return link.moveBack(aside, checkout)
}

// asidePath is the same for every attempt, which lets a later one find what an
// interrupted one left.
func asidePath(checkout string) string {
	sum := sha256.Sum256([]byte(filepath.Base(checkout)))
	return filepath.Join(filepath.Dir(checkout), asidePrefix+hex.EncodeToString(sum[:4]))
}

// readCheckoutLink reads both files. Neither the checkout, its .git file nor
// its administration directory may be a symbolic link: the way there can be one.
func readCheckoutLink(checkout string) (checkoutLink, error) {
	link := checkoutLink{}
	if st, err := os.Lstat(checkout); err != nil {
		return link, err
	} else if !st.IsDir() {
		return link, errNotLinked
	}
	data, err := readRegular(filepath.Join(checkout, ".git"))
	if err != nil {
		return link, err
	}
	admin, ok := strings.CutPrefix(strings.TrimRight(string(data), "\r\n"), "gitdir: ")
	if !ok || admin == "" {
		return link, errNotLinked
	}
	if link.admin = filepath.FromSlash(admin); !filepath.IsAbs(link.admin) {
		link.admin = filepath.Join(physicalPath(checkout), link.admin)
	}
	if st, err := os.Lstat(link.admin); err != nil {
		return link, err
	} else if !st.IsDir() {
		return link, errNotLinked
	}
	link.admin = physicalPath(link.admin)
	if data, err = readRegular(filepath.Join(link.admin, "gitdir")); err != nil {
		return link, err
	}
	link.gitdir = strings.TrimRight(string(data), "\r\n")
	if path.Base(link.gitdir) != ".git" {
		return link, errors.New("unexpected worktree registration")
	}
	return link, nil
}

func readRegular(file string) ([]byte, error) {
	if st, err := os.Lstat(file); err != nil {
		return nil, err
	} else if !st.Mode().IsRegular() {
		return nil, errNotLinked
	}
	return os.ReadFile(file)
}

// physicalPath resolves links the way Git does before it follows a relative
// link file.
func physicalPath(p string) string {
	if resolved, err := filepath.EvalSymlinks(p); err == nil {
		return resolved
	}
	return p
}

func sameFile(stat func(string) (os.FileInfo, error), a, b string) bool {
	sa, err := stat(a)
	if err != nil {
		return false
	}
	sb, err := stat(b)
	return err == nil && os.SameFile(sa, sb)
}

// registeredLink returns the link of a checkout that the repository registers
// at this very place, in both directions and as Git itself resolves it.
func registeredLink(ctx context.Context, checkout string) (checkoutLink, error) {
	link, err := readCheckoutLink(checkout)
	if err != nil {
		return link, err
	}
	if err := ctx.Err(); err != nil {
		return link, err // Git would only seem to disagree.
	}
	if !link.registers(checkout) || CheckWorktreeGitDir(ctx, physicalPath(checkout), filepath.Dir(filepath.Dir(link.admin))) != "" {
		return link, errNotRegistered
	}
	if top, err := ReadGit(ctx, checkout, "rev-parse", "--show-toplevel"); err != nil || !sameFile(os.Lstat, GitPath(top), checkout) {
		return link, errNotRegistered
	}
	return link, nil
}

// registered is the directory the repository records for this link.
func (l checkoutLink) registered() string {
	dir := filepath.FromSlash(path.Dir(l.gitdir))
	if !filepath.IsAbs(dir) {
		dir = filepath.Join(l.admin, dir)
	}
	return dir
}

// registers reports whether the repository records checkout itself. Comparing
// files rather than text accepts every alias of the way there (a linked parent,
// letter case, Unicode forms); a link in place of the checkout is none.
func (l checkoutLink) registers(checkout string) bool {
	return sameFile(os.Lstat, l.registered(), checkout) && sameFile(os.Stat, filepath.Dir(l.registered()), filepath.Dir(checkout))
}

// names is registers for a directory that may be missing.
func (l checkoutLink) names(checkout string) bool {
	return filepath.Base(l.registered()) == filepath.Base(checkout) && sameFile(os.Stat, filepath.Dir(l.registered()), filepath.Dir(checkout))
}

// register records the checkout's directory name in the repository, keeping the
// rest of the recorded path as Git spelled it (relative links, aliases).
func (l checkoutLink) register(name string) error {
	at := filepath.Join(l.admin, "gitdir")
	next := at + ".persona-new"
	value := path.Join(path.Dir(path.Dir(l.gitdir)), name, ".git") + "\n"
	if err := os.WriteFile(next, []byte(value), 0o644); err != nil {
		return err
	}
	return os.Rename(next, at)
}

func (l checkoutLink) lock() error {
	f, err := os.OpenFile(filepath.Join(l.admin, "locked"), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
	if err != nil {
		return err
	}
	_, err = f.WriteString(asideLockReason + "\n")
	return errors.Join(err, f.Close())
}

// unlock removes only the lock made here, never one the user set.
func (l checkoutLink) unlock() error {
	at := filepath.Join(l.admin, "locked")
	data, err := os.ReadFile(at)
	if errors.Is(err, os.ErrNotExist) || err == nil && strings.TrimSpace(string(data)) != asideLockReason {
		return nil
	}
	if err != nil {
		return err
	}
	return os.Remove(at)
}

func (l checkoutLink) move(ctx context.Context, from, to string) error {
	if err := l.lock(); err != nil {
		return fmt.Errorf("the worktree could not be locked: %w", err)
	}
	defer func() { _ = l.unlock() }()
	// Under the lock no other removal can change what was checked before it.
	if held, err := registeredLink(ctx, from); err != nil || held != l {
		return cmp.Or(err, errNotRegistered)
	}
	if _, err := os.Lstat(to); !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("%s is left from an earlier removal", to)
	}
	if err := os.Rename(from, to); err != nil {
		return err
	}
	if err := l.register(filepath.Base(to)); err != nil {
		return errors.Join(err, l.moveBack(to, from))
	}
	return nil
}

// moveBack does not depend on a context: a canceled request must not leave the
// checkout under its temporary name.
func (l checkoutLink) moveBack(aside, checkout string) error {
	if _, err := os.Lstat(aside); errors.Is(err, os.ErrNotExist) {
		return nil
	}
	// Git may have dropped the registration before its deletion failed.
	_, err := os.Stat(l.admin)
	registered := err == nil
	if registered && l.unlock() == nil && l.lock() == nil {
		defer func() { _ = l.unlock() }()
	}
	// A writer may have recreated the original path. An empty directory gives
	// way; with content in it both copies stay, and Git keeps the sibling name.
	_ = syscall.Rmdir(checkout)
	if err := os.Rename(aside, checkout); err != nil {
		return &StrandedCheckoutError{path: aside, err: err}
	}
	if !registered {
		return nil
	}
	return l.register(filepath.Base(checkout))
}

// UnchangedSince records the files a plain status leaves out (ignored files and
// tracked files marked skip-worktree or assume-unchanged) and returns the Rescan
// for removals that may take them along: it refuses any change status reports,
// and any of those files that is new or different since.
func UnchangedSince(ctx context.Context, checkout string) (Rescan, string) {
	before, code := hiddenFiles(ctx, checkout)
	if code != "" {
		return nil, code
	}
	return func(ctx context.Context, checkout string) string {
		now, code := hiddenFiles(ctx, checkout)
		if code != "" {
			return code
		}
		for name, file := range now {
			if seen, ok := before[name]; !ok || seen != file {
				return "worktree_ignored_files"
			}
		}
		return ""
	}, ""
}

func hiddenFiles(ctx context.Context, checkout string) (map[string]hiddenFile, string) {
	files := map[string]hiddenFile{}
	add := func(rel string, info fs.FileInfo) {
		files[rel] = hiddenFile{size: info.Size(), mtime: info.ModTime().UnixNano(), kind: info.Mode().Type()}
	}
	record := func(rel string) string {
		rel = filepath.FromSlash(strings.TrimSuffix(rel, "/"))
		info, err := os.Lstat(filepath.Join(checkout, rel))
		if errors.Is(err, os.ErrNotExist) {
			return ""
		}
		if err != nil {
			return "inspection_failed"
		}
		if !info.IsDir() {
			add(rel, info)
			return ""
		}
		// Git lists a nested repository as one entry.
		err = filepath.WalkDir(filepath.Join(checkout, rel), func(p string, d fs.DirEntry, err error) error {
			if err != nil || d.IsDir() {
				return err
			}
			info, err := d.Info()
			if err != nil {
				return err
			}
			name, err := filepath.Rel(checkout, p)
			if err == nil {
				add(name, info)
			}
			return err
		})
		if err != nil {
			return "inspection_failed"
		}
		return ""
	}
	if code, _ := inspectRecordsWithin(ctx, hiddenFilesTimeout, checkout, func(rec string) string {
		rel, ignored := strings.CutPrefix(rec, "!! ")
		if !ignored {
			return "worktree_dirty"
		}
		return record(rel)
	}, "status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignored", "--ignore-submodules=none"); code != "" {
		return nil, code
	}
	if code, _ := inspectRecordsWithin(ctx, hiddenFilesTimeout, checkout, func(rec string) string {
		tag, rel, ok := strings.Cut(rec, " ")
		if !ok || tag == "H" {
			return ""
		}
		return record(rel)
	}, "ls-files", "-v", "-z"); code != "" {
		return nil, code
	}
	return files, ""
}
