package xiumiprojects

import (
	"context"
	"net/url"
	"slices"
	"strings"
	"time"
)

// maxRuns bounds how many of a task's sessions are looked at, the newest ones.
const maxRuns = 60

// A run is either the work itself or a review of it.
const (
	roleWork   = "work"
	roleReview = "review"
)

// reviewVia starts the via of a session the supervisor opened to review the work.
const reviewVia = "rv_"

type runsPart struct {
	Total int   `json:"total"`
	Items []run `json:"items"`
}

// run is one of the task's sessions. N counts them in the order they joined the task, from 1.
type run struct {
	N         int    `json:"n"`
	MachineID string `json:"machine_id"`
	SessionID string `json:"session_id"`
	Agent     string `json:"agent,omitempty"`
	Title     string `json:"title,omitempty"`
	Role      string `json:"role"`
	Source    string `json:"source,omitempty"`
	Model     string `json:"model,omitempty"`
	Effort    string `json:"effort,omitempty"`
	// State is the session's state as the session list says it; empty when the session could not be looked up, and
	// Reason says why.
	State    string `json:"state,omitempty"`
	Reason   string `json:"reason,omitempty"`
	Archived bool   `json:"archived,omitempty"`
	Running  bool   `json:"running,omitempty"`
	LinkedAt string `json:"linked_at,omitempty"`
	// StartedAt and EndedAt are the session's first and last activity. A run still working has no end, and its
	// duration is counted up to now. The time in between includes any time it waited.
	StartedAt  string `json:"started_at,omitempty"`
	EndedAt    string `json:"ended_at,omitempty"`
	Seconds    *int64 `json:"duration_seconds,omitempty"`
	Branch     string `json:"branch,omitempty"`
	Cwd        string `json:"cwd,omitempty"`
	StartError string `json:"start_error,omitempty"`

	repoRoot string
}

type sessionRow struct {
	Title     string `json:"title"`
	Agent     string `json:"agent"`
	Model     string `json:"model"`
	Effort    string `json:"effort"`
	State     string `json:"state"`
	Status    string `json:"status"`
	Archived  bool   `json:"archived"`
	StartedAt string `json:"started_at"`
	UpdatedAt string `json:"updated_at"`
	Cwd       string `json:"cwd"`
	RepoRoot  string `json:"repo_root"`
	Branch    string `json:"branch"`
}

func (p runsPart) has(machine, session string) bool {
	return slices.ContainsFunc(p.Items, func(r run) bool { return r.MachineID == machine && r.SessionID == session })
}

func (s *deliveryService) runs(ctx context.Context, hub hubReader, task taskAnswer) runsPart {
	ctx, stop := context.WithTimeout(ctx, runsWait)
	defer stop()
	list := task.sessions()
	out := runsPart{Total: len(list), Items: list}
	if len(list) > maxRuns {
		out.Items = list[len(list)-maxRuns:]
	}
	each(len(out.Items), func(i int) { out.Items[i].lookUp(ctx, hub, s.now()) })
	return out
}

// sessions lists each session once, in the order they joined. A session handed over from or to counts even after its
// link to the task is gone.
func (t taskAnswer) sessions() []run {
	list := []run{}
	at := map[[2]string]int{}
	add := func(r run) {
		key := [2]string{r.MachineID, r.SessionID}
		if r.MachineID == "" || r.SessionID == "" && r.StartError == "" {
			return
		}
		if i, ok := at[key]; ok && r.SessionID != "" {
			if before(r.LinkedAt, list[i].LinkedAt) {
				list[i].LinkedAt = r.LinkedAt
			}
			return
		}
		at[key] = len(list)
		list = append(list, r)
	}
	for _, a := range t.facts.Task.Agents {
		role := roleWork
		if strings.HasPrefix(a.Via, reviewVia) {
			role = roleReview
		}
		add(run{
			MachineID: a.MachineID, SessionID: a.SessionID, Agent: a.Agent, Title: a.Title, Role: role, Source: a.Source,
			LinkedAt: a.LinkedAt, EndedAt: a.ReleasedAt, Cwd: a.Cwd, StartError: a.StartError,
		})
	}
	for _, h := range t.facts.Handoffs {
		add(run{MachineID: h.SourceMachine, SessionID: h.SourceSession, Role: roleWork, LinkedAt: h.CreatedAt})
		// Its own link says when the receiver joined; the record's time would put it level with the one before it.
		if _, linked := at[[2]string{h.TargetMachine, h.TargetSession}]; !linked {
			add(run{MachineID: h.TargetMachine, SessionID: h.TargetSession, Role: roleWork, LinkedAt: h.CreatedAt})
		}
	}
	slices.SortStableFunc(list, func(a, b run) int { return compareTimes(a.LinkedAt, b.LinkedAt) })
	for i := range list {
		list[i].N = i + 1
	}
	return list
}

// lookUp adds what the session list knows. Without it the run keeps what the task recorded.
func (r *run) lookUp(ctx context.Context, hub hubReader, now time.Time) {
	if r.SessionID == "" {
		r.Reason = whyNotStarted
		return
	}
	var out struct {
		Sessions []sessionRow `json:"sessions"`
	}
	err := hub.get(ctx, "/api/v1/sessions", url.Values{
		"machine_id": {r.MachineID}, "session_id": {r.SessionID}, "include_archived": {"1"}, "summary": {"0"}, "limit": {"1"},
	}, &out)
	switch {
	case err != nil:
		r.Reason = why(err)
	case len(out.Sessions) == 0:
		r.Reason = whyGone
	default:
		r.fill(out.Sessions[0])
	}
	r.time(now)
}

func (r *run) fill(row sessionRow) {
	r.Title, r.Agent = first(row.Title, r.Title), first(row.Agent, r.Agent)
	r.Cwd, r.repoRoot, r.Branch = first(row.Cwd, r.Cwd), row.RepoRoot, row.Branch
	r.Model, r.Effort, r.State, r.Archived = row.Model, row.Effort, first(row.State, row.Status), row.Archived
	r.Running = r.State == "working"
	r.StartedAt = row.StartedAt
	switch {
	case r.Running:
		r.EndedAt = ""
	case !zeroTime(row.UpdatedAt):
		r.EndedAt = row.UpdatedAt
	}
}

// time fills the duration only from two known moments.
func (r *run) time(now time.Time) {
	if zeroTime(r.StartedAt) {
		r.StartedAt = r.LinkedAt
	}
	from, ok := parseTime(r.StartedAt)
	if !ok {
		return
	}
	to := now
	if !r.Running {
		if to, ok = parseTime(r.EndedAt); !ok {
			r.EndedAt = ""
			return
		}
	}
	if sec := int64(to.Sub(from).Seconds()); sec >= 0 {
		r.Seconds = &sec
	}
}

func parseTime(s string) (time.Time, bool) {
	t, err := time.Parse(time.RFC3339, s)
	return t, err == nil && !t.IsZero()
}

func zeroTime(s string) bool {
	_, ok := parseTime(s)
	return !ok
}

// compareTimes sorts a missing time last.
func compareTimes(a, b string) int {
	x, okx := parseTime(a)
	y, oky := parseTime(b)
	switch {
	case okx && oky:
		return x.Compare(y)
	case okx:
		return -1
	case oky:
		return 1
	}
	return 0
}

func before(a, b string) bool { return !zeroTime(a) && compareTimes(a, b) < 0 }
