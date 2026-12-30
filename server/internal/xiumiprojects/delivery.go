package xiumiprojects

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/nwverse/persona/server/internal/apierr"
	"github.com/nwverse/persona/server/internal/assistantwire"
	"github.com/nwverse/persona/server/internal/i18n"
)

// The parts a request can add to the overview and reviews that every answer has.
const (
	partRuns  = "runs"
	partUsage = "usage"
	partDiff  = "diff"
)

// Each part has its own time, so a computer that hangs costs that part and not the answer.
const (
	taskWait  = 20 * time.Second
	runsWait  = 15 * time.Second
	usageWait = 90 * time.Second
	diffWait  = 60 * time.Second
)

// noteText matches a note the page appended to a task's notes: a line with the time, then its text up to the next one.
var noteText = regexp.MustCompile(`(?m)^\*\*Note (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)\*\*[ \t]*\n`)

// overviewFields are the task's own fields the page shows. They are passed on as the task route wrote them, so their
// meaning stays with the task store.
var overviewFields = []string{
	"id", "manager", "title", "notes", "phase", "priority", "created_at", "updated_at", "state_revision",
	"wait", "wait_state", "working", "idle", "needs", "due_at", "done_at", "done_by", "done_reason",
	"cancelled_at", "cancelled_reason", "reopened_at", "close_guard", "brief", "ask", "delivery", "check",
	"result_report", "stage", "pr_url", "pr_status", "other_prs", "start_error",
}

type deliveryService struct {
	routes http.Handler
	now    func() time.Time
}

type delivery struct {
	Overview overview   `json:"overview"`
	Reviews  reviews    `json:"reviews"`
	Runs     *runsPart  `json:"runs,omitempty"`
	Usage    *usagePart `json:"usage,omitempty"`
	Diff     *diffPart  `json:"diff,omitempty"`
	At       string     `json:"at"`
}

type overview struct {
	Task map[string]json.RawMessage `json:"task"`
	// Description is the notes without the ones the page appended, which are events of the reviews.
	Description string                       `json:"description"`
	Criteria    []map[string]json.RawMessage `json:"criteria"`
	Links       json.RawMessage              `json:"links,omitempty"`
	Gates       json.RawMessage              `json:"gates,omitempty"`
	Blocks      json.RawMessage              `json:"blocks,omitempty"`
	Results     json.RawMessage              `json:"results,omitempty"`
	Recap       json.RawMessage              `json:"recap,omitempty"`
	// Session is the one that last worked on the task, for a link to it before the runs are read.
	Session *sessionRef `json:"session,omitempty"`
}

type sessionRef struct {
	MachineID string `json:"machine_id"`
	SessionID string `json:"session_id"`
}

// taskAnswer is GET /api/v1/tasks/{id} twice: as it was written, to pass on, and as the facts read here.
type taskAnswer struct {
	raw struct {
		Task     map[string]json.RawMessage   `json:"task"`
		Criteria []map[string]json.RawMessage `json:"criteria"`
		Links    json.RawMessage              `json:"links"`
		Gates    json.RawMessage              `json:"gates"`
		Blocks   json.RawMessage              `json:"blocks"`
		Results  json.RawMessage              `json:"results"`
		Recap    json.RawMessage              `json:"recap"`
	}
	facts struct {
		Task      taskFacts      `json:"task"`
		Decisions []taskDecision `json:"decisions"`
		Links     []taskLink     `json:"links"`
		Handoffs  []taskHandoff  `json:"handoffs"`
	}
}

type taskFacts struct {
	Title       string           `json:"title"`
	Phase       string           `json:"phase"`
	PartOf      string           `json:"part_of"`
	Direction   string           `json:"effective_direction_id"`
	Supervisor  string           `json:"supervisor"`
	Origin      string           `json:"origin"`
	Notes       string           `json:"notes"`
	Agents      []taskAgent      `json:"agents"`
	Supervision *taskSupervision `json:"supervision"`
	Ask         *taskAsk         `json:"ask"`
	Check       *taskCheck       `json:"check"`
	PRURL       string           `json:"pr_url"`
	PRStatus    *prFacts         `json:"pr_status"`
	OtherPRs    []prFacts        `json:"other_prs"`
	StartError  string           `json:"start_error"`
	Brief       struct {
		WorkMode assistantwire.WorkMode `json:"work_mode_now"`
	} `json:"brief"`
	DoneBy          string `json:"done_by"`
	DoneReason      string `json:"done_reason"`
	CancelledReason string `json:"cancelled_reason"`
}

type taskAgent struct {
	MachineID  string `json:"machine_id"`
	SessionID  string `json:"session_id"`
	LinkedAt   string `json:"linked_at"`
	ReleasedAt string `json:"released_at"`
	Dismissed  string `json:"dismissed_at"`
	Title      string `json:"title"`
	Cwd        string `json:"cwd"`
	Agent      string `json:"agent"`
	StartError string `json:"start_error"`
	Source     string `json:"source"`
	Via        string `json:"via"`
}

type taskHandoff struct {
	SourceMachine string `json:"source_machine"`
	SourceSession string `json:"source_session"`
	TargetMachine string `json:"target_machine"`
	TargetSession string `json:"target_session"`
	CreatedAt     string `json:"created_at"`
}

type taskLink struct {
	URL string `json:"url"`
}

type taskDecision struct {
	ID            string `json:"id"`
	Question      string `json:"question"`
	Choice        string `json:"choice"`
	Reason        string `json:"reason"`
	Source        string `json:"source"`
	SourceMachine string `json:"source_machine"`
	SourceSession string `json:"source_session"`
	SupersededBy  string `json:"superseded_by"`
	CreatedAt     string `json:"created_at"`
}

// NewDeliveryHandler answers one task's delivery: what was asked, what ran, what it cost and changed, and how it was
// reviewed. The pattern it is mounted on names the task id. It asks routes, the hub's own API behind its
// authentication, as the caller; it reads no store of its own and changes nothing.
func NewDeliveryHandler(routes http.Handler) http.Handler {
	return &deliveryService{routes: routes, now: time.Now}
}

func (s *deliveryService) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	parts, err := askedParts(r.URL.Query())
	if err == nil && !refPattern.MatchString(id) {
		err = invalid("the task is not a valid id")
	}
	var file *diffFile
	if err == nil {
		file, err = askedFile(r.URL.Query(), parts)
	}
	if err != nil {
		apierr.WriteCode(w, http.StatusBadRequest, "invalid_request", err)
		return
	}
	hub := hubReader{routes: s.routes, from: r, lang: i18n.OfWriter(w)}
	task, err := readTask(r.Context(), hub, id)
	if err != nil {
		passOn(w, err)
		return
	}
	out := delivery{Overview: task.overview(), Reviews: s.reviews(r.Context(), hub, id, task), At: s.stamp()}
	if len(parts) == 0 {
		send(w, out)
		return
	}
	runs := s.runs(r.Context(), hub, task)
	if file != nil && !runs.has(file.machine, file.session) {
		apierr.WriteCode(w, http.StatusBadRequest, "invalid_request", invalid("the session is not one of the task's"))
		return
	}
	// The parts ask different routes, so they are read side by side.
	each(len(parts), func(i int) {
		switch parts[i] {
		case partRuns:
			out.Runs = &runs
		case partUsage:
			usage := readUsage(r.Context(), hub, runs)
			out.Usage = &usage
		case partDiff:
			diff := readDiff(r.Context(), hub, task, runs, file)
			out.Diff = &diff
		}
	})
	send(w, out)
}

func (s *deliveryService) stamp() string { return s.now().UTC().Format(time.RFC3339) }

func send(w http.ResponseWriter, out delivery) {
	w.Header().Set("Cache-Control", "no-store")
	apierr.WriteJSON(w, out)
}

// askedParts reads include, a comma-separated list that may also be repeated.
func askedParts(query url.Values) ([]string, error) {
	var parts []string
	for _, part := range strings.Split(strings.Join(query["include"], ","), ",") {
		part = strings.TrimSpace(part)
		switch {
		case part == "" || slices.Contains(parts, part):
		case part == partRuns || part == partUsage || part == partDiff:
			parts = append(parts, part)
		default:
			return nil, invalid("include takes runs, usage and diff")
		}
	}
	return parts, nil
}

func readTask(ctx context.Context, hub hubReader, id string) (taskAnswer, error) {
	ctx, stop := context.WithTimeout(ctx, taskWait)
	defer stop()
	var body json.RawMessage
	var task taskAnswer
	if err := hub.get(ctx, "/api/v1/tasks/"+url.PathEscape(id), nil, &body); err != nil {
		return task, err
	}
	if err := json.Unmarshal(body, &task.raw); err != nil {
		return task, err
	}
	return task, json.Unmarshal(body, &task.facts)
}

// passOn answers with the task route's own refusal, so a client reads the same status, code and words it would get there.
func passOn(w http.ResponseWriter, err error) {
	var no *refusal
	switch {
	case errors.As(err, &no) && json.Valid(no.body):
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(no.status)
		_, _ = w.Write(no.body)
	case errors.As(err, &no):
		apierr.Write(w, no.status, errors.New(first(http.StatusText(no.status), "refused")))
	case why(err) == whyTimeout:
		apierr.WriteCode(w, http.StatusGatewayTimeout, "timeout", errors.New("the task was not read in time"))
	default:
		apierr.Write(w, http.StatusBadGateway, errors.New("the task could not be read"))
	}
}

func (t taskAnswer) overview() overview {
	out := overview{
		Task: map[string]json.RawMessage{}, Criteria: t.criteria(), Links: t.raw.Links, Gates: t.raw.Gates,
		Blocks: t.raw.Blocks, Results: t.raw.Results, Recap: t.raw.Recap,
	}
	for _, name := range overviewFields {
		if v, ok := t.raw.Task[name]; ok {
			out.Task[name] = v
		}
	}
	out.Description, _ = splitNotes(t.facts.Task.Notes)
	for _, r := range slices.Backward(t.sessions()) {
		if r.Role == roleWork && r.SessionID != "" {
			out.Session = &sessionRef{r.MachineID, r.SessionID}
			break
		}
	}
	return out
}

// criteria are the brief's lines, whose state already counts the reviews, with the evidence only the review ledger has.
// A task supervised without a brief has the ledger alone.
func (t taskAnswer) criteria() []map[string]json.RawMessage {
	ledger := t.facts.Task.Supervision.ledger()
	if len(t.raw.Criteria) == 0 {
		if ledger == nil {
			return []map[string]json.RawMessage{}
		}
		return ledger
	}
	byText := map[string]map[string]json.RawMessage{}
	for _, line := range ledger {
		byText[string(line["criterion"])] = line
	}
	for _, line := range t.raw.Criteria {
		for name, v := range byText[string(line["criterion"])] {
			if _, ok := line[name]; !ok {
				line[name] = v
			}
		}
	}
	return t.raw.Criteria
}

func (v *taskSupervision) ledger() []map[string]json.RawMessage {
	if v == nil {
		return nil
	}
	return v.Criteria
}

type note struct{ at, text string }

// splitNotes takes the page's own notes out of a task's notes. Text the task was created with is never touched.
func splitNotes(notes string) (string, []note) {
	marks := noteText.FindAllStringSubmatchIndex(notes, -1)
	if len(marks) == 0 {
		return notes, nil
	}
	var list []note
	for i, m := range marks {
		end := len(notes)
		if i+1 < len(marks) {
			end = marks[i+1][0]
		}
		list = append(list, note{notes[m[2]:m[3]], strings.TrimSpace(notes[m[1]:end])})
	}
	return strings.TrimSpace(notes[:marks[0][0]]), list
}
