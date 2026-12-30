package xiumiprojects

import (
	"context"
	"encoding/json"
	"net/url"
	"slices"
	"strings"
)

// The kinds of event a task's reviews are told in.
const (
	eventLifecycle  = "lifecycle"
	eventReview     = "review"
	eventAutoReview = "auto_review"
	eventFinding    = "finding"
	eventDecision   = "decision"
	eventAsk        = "ask"
	eventCheck      = "check"
	eventReport     = "report"
	eventAnswer     = "answer"
	eventNote       = "note"
)

// Who an event is by, where the page has a word for them. Another value is passed on as the task recorded it.
const (
	byOwner      = "owner"
	bySupervisor = "supervisor"
	byReviewer   = "reviewer"
	byAgent      = "agent"
	byJudge      = "judge"
)

// reviews is everything said about the work, the oldest first. Partial says the task's lifecycle could not be read.
type reviews struct {
	State   string  `json:"state,omitempty"`
	Round   int     `json:"round"`
	Partial bool    `json:"partial,omitempty"`
	Events  []event `json:"events"`
}

type event struct {
	At      string `json:"at,omitempty"`
	Kind    string `json:"kind"`
	By      string `json:"by,omitempty"`
	Verdict string `json:"verdict,omitempty"`
	Round   int    `json:"round,omitempty"`
	Title   string `json:"title,omitempty"`
	Text    string `json:"text,omitempty"`
	Detail  string `json:"detail,omitempty"`
	// Checks are a review's findings on each criterion.
	Checks   []json.RawMessage `json:"checks,omitempty"`
	Count    int               `json:"count,omitempty"`
	Blocking int               `json:"blocking,omitempty"`
	// MachineID and SessionID open the session it was said in.
	MachineID string `json:"machine_id,omitempty"`
	SessionID string `json:"session_id,omitempty"`
	// Replaced: a newer decision took its place.
	Replaced bool `json:"replaced,omitempty"`
}

type taskSupervision struct {
	State         string                       `json:"state"`
	Round         int                          `json:"round"`
	Criteria      []map[string]json.RawMessage `json:"criteria"`
	Reviews       []taskReview                 `json:"reviews"`
	AutoReview    *autoReview                  `json:"auto_review"`
	Progress      *taskProgress                `json:"progress"`
	Investigation *struct {
		Items []taskFinding `json:"items"`
	} `json:"investigation_findings"`
}

type taskReview struct {
	At               string            `json:"at"`
	Verdict          string            `json:"verdict"`
	By               string            `json:"by"`
	Round            int               `json:"round"`
	Checks           []json.RawMessage `json:"checks"`
	Note             string            `json:"note"`
	Reason           string            `json:"reason"`
	Headline         string            `json:"headline"`
	Recommend        string            `json:"recommend"`
	EvidenceDetail   string            `json:"evidence_detail"`
	UserCheck        bool              `json:"user_check"`
	OwnerResponse    string            `json:"owner_response"`
	OwnerResponseAt  string            `json:"owner_response_at"`
	VerifiedDelivery *struct {
		PRHeads map[string]string `json:"pr_heads"`
	} `json:"verified_delivery"`
}

type autoReview struct {
	State     string `json:"state"`
	Round     int    `json:"round"`
	Outcome   string `json:"outcome"`
	Findings  string `json:"findings"`
	Count     int    `json:"count"`
	Blocking  int    `json:"blocking"`
	StartedAt string `json:"started_at"`
	EndedAt   string `json:"ended_at"`
	Model     string `json:"model"`
	Error     string `json:"error"`
	MachineID string `json:"machine_id"`
	SessionID string `json:"session_id"`
}

type taskFinding struct {
	Summary    string `json:"summary"`
	Next       string `json:"next"`
	Source     string `json:"source"`
	ReportedAt string `json:"reported_at"`
}

type taskProgress struct {
	Kind   string `json:"kind"`
	Text   string `json:"text"`
	Detail string `json:"detail"`
	At     string `json:"at"`
}

type taskAsk struct {
	AskedAt   string `json:"asked_at"`
	Verdict   string `json:"verdict"`
	Headline  string `json:"headline"`
	Question  string `json:"question"`
	Recommend string `json:"recommend"`
	Detail    string `json:"detail"`
	Summary   string `json:"summary"`
}

type taskCheck struct {
	Verdict string `json:"verdict"`
	Reason  string `json:"reason"`
	At      string `json:"at"`
}

func (s *deliveryService) reviews(ctx context.Context, hub hubReader, id string, task taskAnswer) reviews {
	ctx, stop := context.WithTimeout(ctx, runsWait)
	defer stop()
	out := reviews{Events: task.said()}
	if v := task.facts.Task.Supervision; v != nil {
		out.State, out.Round = v.State, v.Round
	}
	var line struct {
		Events []struct {
			Kind string `json:"kind"`
			At   string `json:"at"`
		} `json:"events"`
	}
	if err := hub.get(ctx, "/api/v1/tasks/"+url.PathEscape(id)+"/timeline", nil, &line); err != nil {
		out.Partial = true
	}
	for _, e := range line.Events {
		got := event{At: e.At, Kind: eventLifecycle, Verdict: e.Kind}
		switch e.Kind {
		case "closed":
			got.By, got.Text = task.facts.Task.DoneBy, task.facts.Task.DoneReason
		case "cancelled":
			got.Text = task.facts.Task.CancelledReason
		}
		out.Events = append(out.Events, got)
	}
	slices.SortStableFunc(out.Events, func(a, b event) int { return compareTimes(a.At, b.At) })
	return out
}

// said collects what the task's detail holds, unsorted.
func (t taskAnswer) said() []event {
	list := []event{}
	facts := t.facts.Task
	if v := facts.Supervision; v != nil {
		list = append(list, v.said()...)
	}
	for _, d := range t.facts.Decisions {
		by := byOwner
		if d.Source == "agent" || d.Source == "outcome" {
			by = byAgent
		}
		list = append(list, event{
			At: d.CreatedAt, Kind: eventDecision, By: by, Title: d.Question, Text: d.Choice, Detail: d.Reason,
			MachineID: d.SourceMachine, SessionID: d.SourceSession, Replaced: d.SupersededBy != "",
		})
	}
	if a := facts.Ask; a != nil && a.AskedAt != "" && !slices.ContainsFunc(list, func(e event) bool {
		return e.Kind == eventReview && e.At == a.AskedAt
	}) {
		list = append(list, event{
			At: a.AskedAt, Kind: eventAsk, By: bySupervisor, Verdict: a.Verdict, Title: first(a.Headline, a.Question, a.Summary),
			Text: a.Recommend, Detail: a.Detail,
		})
	}
	if c := facts.Check; c != nil && c.Verdict != "" {
		list = append(list, event{At: c.At, Kind: eventCheck, By: byJudge, Verdict: c.Verdict, Text: c.Reason})
	}
	_, notes := splitNotes(facts.Notes)
	for _, n := range notes {
		list = append(list, event{At: n.at, Kind: eventNote, By: byOwner, Text: n.text})
	}
	return list
}

func (v *taskSupervision) said() []event {
	var list []event
	for _, r := range v.Reviews {
		list = append(list, event{
			At: r.At, Kind: eventReview, By: first(r.By, bySupervisor), Verdict: r.Verdict, Round: r.Round, Title: r.Headline,
			Text: first(r.Note, r.Reason, r.Recommend), Detail: r.EvidenceDetail, Checks: r.Checks,
		})
		if strings.TrimSpace(r.OwnerResponse) != "" {
			list = append(list, event{At: first(r.OwnerResponseAt, r.At), Kind: eventAnswer, By: byOwner, Title: r.Headline, Text: r.OwnerResponse})
		}
	}
	if a := v.AutoReview; a != nil {
		at := a.EndedAt
		if zeroTime(at) {
			at = a.StartedAt
		}
		list = append(list, event{
			At: at, Kind: eventAutoReview, By: byReviewer, Verdict: first(a.Outcome, a.State), Round: a.Round, Text: a.Findings,
			Detail: a.Error, Count: a.Count, Blocking: a.Blocking, MachineID: a.MachineID, SessionID: a.SessionID,
		})
	}
	if v.Investigation != nil {
		for _, f := range v.Investigation.Items {
			list = append(list, event{At: f.ReportedAt, Kind: eventFinding, By: byAgent, Title: f.Summary, Text: f.Next, Detail: f.Source})
		}
	}
	if p := v.Progress; p != nil && p.Text != "" {
		list = append(list, event{At: p.At, Kind: eventReport, By: byAgent, Verdict: p.Kind, Text: p.Text, Detail: p.Detail})
	}
	return list
}
