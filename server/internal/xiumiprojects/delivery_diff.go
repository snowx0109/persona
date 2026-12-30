package xiumiprojects

import (
	"context"
	"encoding/json"
	"maps"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/nwverse/persona/server/internal/proto"
)

// What the changes of a diff were read from. A branch is compared with the one it started from; commits leaves out what
// the branch held before the task; in branch_ref the worktree is gone and its branch is read from the repository it
// belonged to.
const (
	fromBranch      = "branch"
	fromCommits     = "commits"
	fromSession     = "session"
	fromUncommitted = "uncommitted"
	fromBranchRef   = "branch_ref"
	fromCommit      = "commit"
)

// The states of a diff that has no reason of its own.
const (
	diffOK      = "ok"
	diffEmpty   = "empty"
	diffUnbound = "unbound"
)

// The first answer lists every file and carries the hunks of the small ones; the others are asked for one at a time. A
// file longer than maxFileLines is cut there.
const (
	maxPageLines   = 3000
	maxListedLines = 400
	maxFileLines   = 5000
	maxLineBytes   = 2000
	maxPlaces      = 4
	maxPaths       = 2
	maxLog         = 200
	prWait         = 8 * time.Second
)

var (
	fullHash   = regexp.MustCompile(`^[0-9a-f]{40}$`)
	commitLink = regexp.MustCompile(`/commit/([0-9a-f]{40})(?:$|[/?#])`)
	hunkHead   = regexp.MustCompile(`^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$`)
)

type diffPart struct {
	// State is ok, empty, unbound (no run has a folder) or the reason nothing could be read. Recorded and PR are filled
	// in every state.
	State     string `json:"state"`
	Source    string `json:"source,omitempty"`
	MachineID string `json:"machine_id,omitempty"`
	SessionID string `json:"session_id,omitempty"`
	Commit    string `json:"commit,omitempty"`
	Branch    string `json:"branch,omitempty"`
	Head      string `json:"head,omitempty"`
	Base      string `json:"base,omitempty"`
	// BaseHash is the commit the files were compared with, which a file asked for later names again.
	BaseHash       string     `json:"base_hash,omitempty"`
	Files          []fileDiff `json:"files"`
	Added          int        `json:"added"`
	Deleted        int        `json:"deleted"`
	FilesTruncated bool       `json:"files_truncated,omitempty"`
	Recorded       recorded   `json:"recorded"`
	PR             *livePR    `json:"pr,omitempty"`
}

type fileDiff struct {
	Path      string `json:"path"`
	OldPath   string `json:"old_path,omitempty"`
	Status    string `json:"status,omitempty"`
	Added     int    `json:"added"`
	Deleted   int    `json:"deleted"`
	Binary    bool   `json:"binary,omitempty"`
	Generated bool   `json:"generated,omitempty"`
	// Withheld: the computer refuses to send this file's content.
	Withheld bool `json:"withheld,omitempty"`
	// Deferred: the hunks were left out and can be asked for. Truncated: there are more than are sent.
	Deferred  bool            `json:"deferred,omitempty"`
	Truncated bool            `json:"truncated,omitempty"`
	Hunks     []proto.GitHunk `json:"hunks,omitempty"`
}

// recorded is what the task itself keeps of its delivery, which needs no computer.
type recorded struct {
	Branch  string          `json:"branch,omitempty"`
	Commits []string        `json:"commits"`
	PRURL   string          `json:"pr_url,omitempty"`
	PRs     json.RawMessage `json:"prs"`

	// base is the tip of the branch the pull request goes into, and since is when the task's first session began.
	base, since string
}

type prFacts struct {
	URL     string `json:"url"`
	HeadOID string `json:"head_oid"`
	BaseOID string `json:"base_oid"`
}

// livePR is the pull request of the folder's branch, read when the task has recorded none.
type livePR struct {
	URL    string `json:"url"`
	Title  string `json:"title"`
	State  string `json:"state"`
	Draft  bool   `json:"draft,omitempty"`
	Checks string `json:"checks,omitempty"`
	Review string `json:"review,omitempty"`
}

// diffFile is one file whose hunks are asked for. The session names the folder: a client never sends a path of a
// computer's own.
type diffFile struct {
	machine, session, source, commit, base string
	paths                                  []string
}

type gitShow struct {
	Files []struct {
		Path     string `json:"path"`
		OrigPath string `json:"orig_path"`
		Added    int    `json:"added"`
		Deleted  int    `json:"deleted"`
		Binary   bool   `json:"binary"`
	} `json:"files"`
	Diff      string `json:"diff"`
	Truncated bool   `json:"truncated"`
}

// askedFile reads the parameters that open one file of the diff; without path there is none.
func askedFile(query url.Values, parts []string) (*diffFile, error) {
	paths := query["path"]
	if len(paths) == 0 {
		return nil, nil
	}
	file := diffFile{
		machine: query.Get("machine_id"), session: query.Get("session_id"), source: query.Get("source"),
		commit: query.Get("commit"), base: query.Get("base"), paths: paths,
	}
	switch {
	case !slices.Contains(parts, partDiff):
		return nil, invalid("path needs include=diff")
	case len(paths) > maxPaths:
		return nil, invalid("path takes a file and the name it had before")
	case slices.ContainsFunc(paths, func(p string) bool { return p == "" || len(p) > maxPath || strings.ContainsRune(p, 0) }):
		return nil, invalid("the path is not valid")
	case file.machine == "" || file.session == "":
		return nil, invalid("path needs machine_id and session_id")
	case !slices.Contains([]string{fromBranch, fromCommits, fromSession, fromUncommitted, fromBranchRef, fromCommit}, file.source):
		return nil, invalid("the source is not valid")
	case file.source == fromCommit && !fullHash.MatchString(file.commit):
		return nil, invalid("the commit is not valid")
	case (file.base != "" || file.source == fromCommits) && !fullHash.MatchString(file.base):
		return nil, invalid("the base is not valid")
	}
	return &file, nil
}

func readDiff(ctx context.Context, hub hubReader, task taskAnswer, runs runsPart, file *diffFile) diffPart {
	ctx, stop := context.WithTimeout(ctx, diffWait)
	defer stop()
	kept := task.recorded(runs)
	if file != nil {
		out := file.read(ctx, hub, runs, kept)
		out.Recorded = kept
		return out
	}
	places := placesOf(runs)
	out := diffPart{State: diffUnbound, Files: []fileDiff{}}
	for i, r := range places {
		got := r.diff(ctx, hub, kept)
		// The newest run explains an empty answer, unless an older one has the changes.
		if i == 0 || got.State == diffOK || out.State != diffEmpty && got.State == diffEmpty {
			out = got
		}
		if got.State == diffOK {
			break
		}
	}
	out.Recorded = kept
	if kept.Branch == "" {
		out.Recorded.Branch = out.Branch
	}
	if len(places) > 0 && kept.PRURL == "" && string(kept.PRs) == "[]" && (out.State == diffOK || out.State == diffEmpty) {
		out.PR = readPR(ctx, hub, out.MachineID, runs)
	}
	return out
}

// placesOf lists the folders the task worked in, the newest first and reviews last, each once.
func placesOf(runs runsPart) []run {
	var work, review []run
	seen := map[[2]string]bool{}
	for _, r := range slices.Backward(runs.Items) {
		key := [2]string{r.MachineID, r.Cwd}
		if r.Cwd == "" || r.SessionID == "" || seen[key] {
			continue
		}
		seen[key] = true
		if r.Role == roleReview {
			review = append(review, r)
		} else {
			work = append(work, r)
		}
	}
	places := append(work, review...)
	return places[:min(len(places), maxPlaces)]
}

// diff tries what says most about the run first: its branch, then what the session itself changed, then the files not
// committed yet. When the folder is gone the repository may still have the branch or a commit the task recorded.
func (r run) diff(ctx context.Context, hub hubReader, kept recorded) diffPart {
	sources, failed := []string{fromBranch, fromSession, fromUncommitted}, ""
	if kept.base != "" {
		out, err := r.review(ctx, hub, fromBranch, kept.base, nil)
		if err == nil && out.State == diffOK {
			return out
		}
		if err == nil {
			// The pull request has it all. The default branch may be farther away and would show others' work.
			sources, failed = sources[1:], diffEmpty
		}
	}
	var whole *diffPart
	for _, source := range sources {
		out, err := r.review(ctx, hub, source, "", nil)
		if err == nil && out.State == diffOK && source == fromBranch {
			own, found := r.own(ctx, hub, out, kept)
			if !found {
				// Nothing here says which commits are the task's, so the whole branch is the last thing to show.
				whole, failed = &out, diffEmpty
				continue
			}
			out = own
		}
		if err == nil && out.State == diffOK {
			return out
		}
		if err == nil {
			failed = diffEmpty
			continue
		}
		reason := why(err)
		if reason != whyUnavailable {
			failed = reason
			break
		}
		// This comparison does not apply here (no default branch, no checkpoint); another one may.
		if failed == "" {
			failed = reason
		}
	}
	if whole != nil {
		return *whole
	}
	if out, ok := r.left(ctx, hub, kept, failed); ok {
		return out
	}
	return diffPart{State: failed, MachineID: r.MachineID, SessionID: r.SessionID, Branch: r.Branch, Files: []fileDiff{}}
}

// left reads what outlives the folder. A recorded commit comes before the branch as a whole, which may hold a fork's
// other work, and after the branch compared with a base that is known.
func (r run) left(ctx context.Context, hub hubReader, kept recorded, failed string) (diffPart, bool) {
	if failed != whyNoFolder && failed != diffEmpty {
		return diffPart{}, false
	}
	branch := func(base string) (diffPart, bool) {
		out, err := r.review(ctx, hub, fromBranchRef, base, nil)
		return out, err == nil && out.State == diffOK
	}
	kin := failed == whyNoFolder && r.repoRoot != "" && r.repoRoot != r.Cwd && r.Branch != ""
	if kin && kept.base != "" {
		if out, ok := branch(kept.base); ok {
			return out, true
		}
	}
	if kin {
		if base := r.upstream(ctx, hub, r.repoRoot, r.Branch); base != "" {
			if out, ok := branch(base); ok {
				return out, true
			}
		}
	}
	for _, hash := range kept.Commits {
		if out, err := r.show(ctx, hub, hash, nil); err == nil && out.State == diffOK {
			return out, true
		}
	}
	if kin {
		return branch("")
	}
	return diffPart{}, false
}

// own narrows a branch compared with the default one to the task's part of it. A branch made from a fork's line of
// work holds everything that line has ahead of the default branch, none of which is the task's. It reports false when
// the branch has such commits and none is known to be the task's.
func (r run) own(ctx context.Context, hub hubReader, whole diffPart, kept recorded) (diffPart, bool) {
	if base := r.upstream(ctx, hub, r.Cwd, whole.Branch); base != "" && base != whole.Base {
		if out, err := r.review(ctx, hub, fromBranch, base, nil); err == nil && out.State == diffOK {
			return out, true
		}
	}
	var log struct {
		Commits []struct {
			Hash string `json:"hash"`
			Date string `json:"date"`
		} `json:"commits"`
	}
	query := url.Values{"cwd": {r.Cwd}, "limit": {strconv.Itoa(maxLog)}}
	if err := hub.get(ctx, machinePath(r.MachineID, "/git/log"), query, &log); err != nil {
		return whole, true
	}
	// The log runs back from the newest commit. A commit is the task's when it was recorded or written since the
	// first session began: a recorded one is often only the last of several.
	oldest, others := "", false
	for _, c := range log.Commits {
		if c.Hash == whole.BaseHash {
			break
		}
		if slices.Contains(kept.Commits, c.Hash) || !zeroTime(kept.since) && !before(c.Date, kept.since) {
			oldest = c.Hash
		} else {
			others = true
		}
	}
	switch {
	case !others:
		return whole, true
	case oldest == "":
		return whole, false
	}
	out, err := r.review(ctx, hub, fromCommits, oldest+"^", nil)
	out.Commit = oldest
	if err != nil || out.State != diffOK {
		return whole, false
	}
	return out, true
}

// upstream is the branch that branch follows, when that is another one than its own copy or the default branch.
func (r run) upstream(ctx context.Context, hub hubReader, cwd, branch string) string {
	var got struct {
		Default  string `json:"default"`
		Branches []struct {
			Name     string `json:"name"`
			Remote   bool   `json:"remote"`
			Upstream string `json:"upstream"`
		} `json:"branches"`
	}
	if branch == "" || hub.get(ctx, machinePath(r.MachineID, "/git/branches"), url.Values{"cwd": {cwd}}, &got) != nil {
		return ""
	}
	for _, b := range got.Branches {
		if b.Remote || b.Name != branch {
			continue
		}
		// A remote's branch is named with the remote before it.
		_, name, _ := strings.Cut(b.Upstream, "/")
		for _, same := range []string{branch, got.Default} {
			if same != "" && (b.Upstream == same || name == same) {
				return ""
			}
		}
		return b.Upstream
	}
	return ""
}

// review compares the run's folder. base is the branch or commit to compare with, or empty for the source's own.
func (r run) review(ctx context.Context, hub hubReader, source, base string, paths []string) (diffPart, error) {
	query := url.Values{"cwd": {r.Cwd}, "scope": {source}}
	if base != "" {
		query.Set("base", base)
	}
	switch source {
	case fromCommits:
		query.Set("scope", proto.ReviewCommit)
	case fromSession:
		query.Set("session", r.SessionID)
	case fromBranchRef:
		query.Set("cwd", r.repoRoot)
		query.Set("scope", fromBranch)
		query.Set("target", r.Branch)
	}
	if len(paths) > 0 {
		query["path"] = paths
	}
	var got proto.GitReview
	if err := hub.get(ctx, machinePath(r.MachineID, "/git/review"), query, &got); err != nil {
		return diffPart{}, err
	}
	out := diffPart{
		State: diffOK, Source: source, MachineID: r.MachineID, SessionID: r.SessionID, Branch: r.Branch,
		Base: first(got.Base.Ref, got.Base.Short), BaseHash: got.Base.Hash, FilesTruncated: got.Truncated, Files: make([]fileDiff, 0, len(got.Files)),
	}
	if fullHash.MatchString(out.Base) {
		out.Base = first(got.Base.Short, out.Base[:9])
	}
	if got.Head != nil {
		out.Head = got.Head.Short
		if source != fromBranchRef {
			out.Branch = got.Head.Branch
		}
	}
	if source == fromBranchRef && got.Target != nil {
		out.Head = got.Target.Short
	}
	for _, f := range got.Files {
		out.Files = append(out.Files, fileDiff{
			Path: f.Path, OldPath: f.OldPath, Status: f.Status, Added: f.Added, Deleted: f.Deleted, Binary: f.Binary,
			Generated: f.Generated, Withheld: f.Refused, Deferred: f.Big, Hunks: f.Hunks,
		})
	}
	return out.settled(len(paths) > 0), nil
}

func (r run) show(ctx context.Context, hub hubReader, hash string, paths []string) (diffPart, error) {
	var got gitShow
	query := url.Values{"cwd": {first(r.repoRoot, r.Cwd)}, "hash": {hash}}
	if err := hub.get(ctx, machinePath(r.MachineID, "/git/show"), query, &got); err != nil {
		return diffPart{}, err
	}
	out := diffPart{
		State: diffOK, Source: fromCommit, MachineID: r.MachineID, SessionID: r.SessionID, Commit: hash, Branch: r.Branch,
		Head: hash[:9], Files: make([]fileDiff, 0, len(got.Files)),
	}
	hunks, last := parseUnified(got.Diff)
	for _, f := range got.Files {
		if len(paths) > 0 && !slices.Contains(paths, f.Path) {
			continue
		}
		file := fileDiff{Path: f.Path, OldPath: f.OrigPath, Added: f.Added, Deleted: f.Deleted, Binary: f.Binary, Hunks: hunks[f.Path]}
		// The computer cuts a long commit's text, so its last file may be short and those after it have none.
		file.Truncated = got.Truncated && !f.Binary && (f.Path == last || hunks[f.Path] == nil)
		// A file whose content it refuses to send is counted, but the text has nothing of it.
		file.Withheld = !got.Truncated && hunks[f.Path] == nil && f.Added+f.Deleted > 0
		out.Files = append(out.Files, file)
	}
	return out.settled(len(paths) > 0), nil
}

// settled counts the files and keeps the answer to a size a page can draw. One file asked for on its own gets more room.
func (d diffPart) settled(alone bool) diffPart {
	if len(d.Files) == 0 {
		d.State = diffEmpty
		return d
	}
	room := maxPageLines
	for i := range d.Files {
		f := &d.Files[i]
		d.Added += f.Added
		d.Deleted += f.Deleted
		lines := 0
		for _, h := range f.Hunks {
			lines += len(h.Lines)
		}
		switch {
		case alone && f.Deferred:
			// Even alone it is more than the computer sends.
			f.Deferred, f.Truncated = false, true
		case alone:
			f.cut(maxFileLines)
		case lines > maxListedLines || lines > room || f.Generated && lines > 0:
			f.Hunks, f.Deferred = nil, true
		default:
			room -= lines
		}
		f.shorten()
	}
	return d
}

func (f *fileDiff) cut(room int) {
	for i := range f.Hunks {
		h := &f.Hunks[i]
		if len(h.Lines) > room {
			h.Lines, f.Truncated = h.Lines[:room], true
			f.Hunks = f.Hunks[:i+1]
			return
		}
		room -= len(h.Lines)
	}
}

// shorten cuts very long lines, such as a minified file's, which would otherwise be sent whole.
func (f *fileDiff) shorten() {
	for _, h := range f.Hunks {
		for i, line := range h.Lines {
			if len(line) > maxLineBytes {
				h.Lines[i], f.Truncated = strings.ToValidUTF8(line[:maxLineBytes], "")+"…", true
			}
		}
	}
}

func (a diffFile) read(ctx context.Context, hub hubReader, runs runsPart, kept recorded) diffPart {
	at := slices.IndexFunc(runs.Items, func(r run) bool { return r.MachineID == a.machine && r.SessionID == a.session })
	r := runs.Items[at]
	out := diffPart{State: whyNoFolder, Files: []fileDiff{}}
	if r.Cwd == "" {
		return out
	}
	var err error
	switch {
	case a.source == fromBranch && a.base != "":
		// The base is where the branch left, so it is compared with as it is.
		out, err = r.review(ctx, hub, fromCommits, a.base, a.paths)
	case a.source == fromSession:
		out, err = r.review(ctx, hub, a.source, "", a.paths)
	case a.source != fromCommit:
		out, err = r.review(ctx, hub, a.source, a.base, a.paths)
	case slices.Contains(kept.Commits, a.commit):
		out, err = r.show(ctx, hub, a.commit, a.paths)
	default:
		out.State = whyGone
	}
	if err != nil {
		return diffPart{State: why(err), Files: []fileDiff{}}
	}
	return out
}

// recorded gathers only what the task states as its delivery. A hash that merely appears in some text may be anything.
func (t taskAnswer) recorded(runs runsPart) recorded {
	facts := t.facts.Task
	out := recorded{Commits: []string{}, PRURL: facts.PRURL}
	add := func(hash string) {
		if fullHash.MatchString(hash) && !slices.Contains(out.Commits, hash) {
			out.Commits = append(out.Commits, hash)
		}
	}
	prs := []json.RawMessage{}
	if facts.PRStatus != nil {
		add(facts.PRStatus.HeadOID)
		if fullHash.MatchString(facts.PRStatus.BaseOID) {
			out.base = facts.PRStatus.BaseOID
		}
		prs = append(prs, t.raw.Task["pr_status"])
	}
	var others []json.RawMessage
	_ = json.Unmarshal(t.raw.Task["other_prs"], &others)
	prs = append(prs, others...)
	for _, pr := range facts.OtherPRs {
		add(pr.HeadOID)
	}
	if v := facts.Supervision; v != nil {
		for _, line := range v.Criteria {
			var artifacts []prFacts
			_ = json.Unmarshal(line["artifacts"], &artifacts)
			for _, a := range artifacts {
				add(a.HeadOID)
			}
		}
		for _, review := range slices.Backward(v.Reviews) {
			if review.VerifiedDelivery != nil {
				for _, hash := range slices.Sorted(maps.Values(review.VerifiedDelivery.PRHeads)) {
					add(hash)
				}
			}
		}
	}
	for _, link := range t.facts.Links {
		if m := commitLink.FindStringSubmatch(link.URL); m != nil {
			add(m[1])
		}
	}
	out.PRs, _ = json.Marshal(prs)
	for _, r := range runs.Items {
		// A session may have worked before it was linked to the task.
		for _, at := range []string{r.LinkedAt, r.StartedAt} {
			if zeroTime(out.since) || before(at, out.since) {
				out.since = at
			}
		}
	}
	for _, r := range slices.Backward(runs.Items) {
		if r.Role == roleWork && r.Branch != "" {
			out.Branch = r.Branch
			break
		}
	}
	return out
}

// readPR asks the folder's own tools, which may be slow or missing, so it is given little time and no answer is fine.
func readPR(ctx context.Context, hub hubReader, machine string, runs runsPart) *livePR {
	ctx, stop := context.WithTimeout(ctx, prWait)
	defer stop()
	at := slices.IndexFunc(placesOf(runs), func(r run) bool { return r.MachineID == machine })
	if at < 0 {
		return nil
	}
	var out struct {
		PR *struct {
			livePR
			ChecksState string          `json:"checks_state"`
			Checks      json.RawMessage `json:"checks"`
		} `json:"pr"`
	}
	query := url.Values{"cwd": {placesOf(runs)[at].Cwd}}
	if err := hub.get(ctx, machinePath(machine, "/git/pr"), query, &out); err != nil || out.PR == nil || out.PR.URL == "" {
		return nil
	}
	pr := out.PR.livePR
	pr.State, pr.Checks, pr.Review = strings.ToLower(pr.State), out.PR.ChecksState, strings.ToLower(pr.Review)
	return &pr
}

// parseUnified reads the hunks of a git diff by file, and names the last file it has text for.
func parseUnified(diff string) (map[string][]proto.GitHunk, string) {
	files := map[string][]proto.GitHunk{}
	var path, last string
	var hunk *proto.GitHunk
	for line := range strings.Lines(diff) {
		line = strings.TrimSuffix(line, "\n")
		if strings.HasPrefix(line, "diff --git ") {
			path, hunk = "", nil
			continue
		}
		if hunk == nil {
			// Between a file's header and its first hunk, --- and +++ name it; a deleted file has only the first.
			for _, mark := range []string{"--- ", "+++ "} {
				if name, ok := strings.CutPrefix(line, mark); ok {
					if name = diffName(name); name != "" {
						path, last = name, name
					}
				}
			}
		}
		if m := hunkHead.FindStringSubmatch(line); m != nil && path != "" {
			old, _ := strconv.Atoi(m[1])
			now, _ := strconv.Atoi(m[2])
			files[path] = append(files[path], proto.GitHunk{Header: m[3], OldStart: old, NewStart: now})
			hunk = &files[path][len(files[path])-1]
			continue
		}
		if hunk != nil && line != "" && strings.ContainsRune(" +-\\", rune(line[0])) {
			hunk.Lines = append(hunk.Lines, line)
		}
	}
	return files, last
}

// diffName is the path of a "--- a/…" or "+++ b/…" line; "" for /dev/null. Git quotes unusual names as C strings.
func diffName(name string) string {
	name = strings.TrimSuffix(name, "\t")
	if strings.HasPrefix(name, `"`) {
		if s, err := strconv.Unquote(name); err == nil {
			name = s
		}
	}
	if name == "/dev/null" || len(name) < 2 {
		return ""
	}
	return name[2:]
}
