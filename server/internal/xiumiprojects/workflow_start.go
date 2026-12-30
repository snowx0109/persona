package xiumiprojects

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"time"

	"github.com/nwverse/persona/server/internal/apierr"
	"github.com/nwverse/persona/server/internal/assistantwire"
)

// startWait bounds a whole start. It goes on when the page is closed: stopping half way would leave a task that is
// recorded as started without a pipeline, or the other way round.
const startWait = 2 * time.Minute

// workflowStart asks for a task to be run on a workflow. MachineID and Path name where its first Agent works; without
// them the task's own Agent takes the first stage, or the pipeline waits for one.
type workflowStart struct {
	WorkflowID string `json:"workflow_id"`
	MachineID  string `json:"machine_id"`
	Path       string `json:"path"`
}

// startRefusal is a start this package refuses, with the code the page has words for.
type startRefusal struct {
	status int
	code   string
	text   string
}

func (e *startRefusal) Error() string { return e.text }

func (s *workflowService) serveStart(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	in, err := readStart(w, r)
	if err == nil && !refPattern.MatchString(id) {
		err = invalid("the task is not a valid id")
	}
	if err != nil {
		apierr.WriteCode(w, http.StatusBadRequest, "invalid_request", err)
		return
	}
	ctx, stop := context.WithTimeout(context.WithoutCancel(r.Context()), startWait)
	defer stop()
	hub := s.hub(w, r)
	agentError, err := s.start(ctx, hub, id, in)
	var no *startRefusal
	var refused *refusal
	switch {
	case errors.As(err, &no):
		apierr.WriteCode(w, no.status, no.code, no)
	case errors.As(err, &refused), errors.Is(err, context.DeadlineExceeded):
		passOn(w, err)
	case err != nil:
		reply(w, state{}, id, err)
	default:
		out := s.run(ctx, hub, id)
		out.AgentError = agentError
		sendJSON(w, out)
	}
}

func readStart(w http.ResponseWriter, r *http.Request) (in workflowStart, err error) {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBody))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&in); err != nil {
		return in, err
	}
	if (in.MachineID == "") != (in.Path == "") {
		return in, invalid("a computer and a folder go together")
	}
	if in.MachineID != "" {
		if !refPattern.MatchString(in.MachineID) {
			return in, invalid("the computer is not a valid id")
		}
		in.Path, err = cleanRepoPath(in.Path)
	}
	return in, err
}

// start puts the task on a workflow. The pipeline exists before the first Agent does, because an Agent that joins a
// task is handed the pipeline's current stage. agentError is why that Agent did not start; the pipeline waits then.
func (s *workflowService) start(ctx context.Context, hub hubReader, id string, in workflowStart) (agentError string, err error) {
	task, err := readTask(ctx, hub, id)
	if err != nil {
		return "", err
	}
	facts := task.facts.Task
	if facts.closed() {
		return "", &startRefusal{http.StatusConflict, "todo_not_open", "the task is closed"}
	}
	if in.MachineID != "" && facts.hasAgent() {
		return "", &startRefusal{http.StatusConflict, "task_has_agent", "an Agent already works on the task, and it takes the first stage where it is"}
	}
	st, err := s.view()
	if err != nil {
		return "", err
	}
	if in.WorkflowID == "" {
		if in.WorkflowID = defaultWorkflow(ctx, hub, st, id, facts); in.WorkflowID == "" {
			return "", &startRefusal{http.StatusBadRequest, "no_default_workflow", "the task's project has no default workflow"}
		}
	}
	w, ok := st.findWorkflow(in.WorkflowID)
	if !ok {
		return "", &startRefusal{http.StatusNotFound, "workflow_not_found", "the workflow does not exist"}
	}
	roles, missing := readRoles(ctx, hub)
	switch missing {
	case "":
	case whyOff:
		return "", &startRefusal{http.StatusConflict, "collaboration_roles_off", "collaboration roles are switched off"}
	default:
		return "", &startRefusal{http.StatusServiceUnavailable, "roles_unavailable", "the collaboration roles could not be read"}
	}
	request, err := w.compile(facts.Title, roles)
	if err != nil {
		return "", &startRefusal{http.StatusConflict, "no_role", err.Error()}
	}
	// The pipeline replaces a cancelled or finished one by itself, but it would also replace one that is at work.
	now, err := readPipeline(ctx, hub, id)
	if err != nil {
		return "", err
	}
	if now != nil && now.Pipeline.active() && !now.Pipeline.untouched() {
		return "", &startRefusal{http.StatusConflict, "workflow_running", "a workflow already runs on the task"}
	}
	// The stricter answer to who accepts the result is on record before anything runs, and the looser one only after, so
	// a start that fails half way never lets the supervisor close what the owner wanted to see.
	accept := func() error { return recordAcceptance(ctx, hub, id, task.facts.Decisions, w.RequireOwnerAcceptance) }
	if w.RequireOwnerAcceptance {
		if err := accept(); err != nil {
			return "", err
		}
	}
	var made pipelineAnswer
	if err := hub.ask(ctx, http.MethodPost, pipelinePath(id), nil, request, &made); err != nil {
		return "", err
	}
	if made.Pipeline == nil {
		return "", errors.New("the pipeline was started without an answer")
	}
	run := &workflowRun{Name: w.Name, StageNames: map[string]string{}, RequireOwnerAcceptance: w.RequireOwnerAcceptance,
		PipelineCreatedAt: made.Pipeline.createdAt()}
	for _, stage := range w.Stages {
		run.StageNames[stage.ID] = stage.Name
	}
	if _, err := s.change(func(st *state, now string) error {
		meta := st.TaskMeta[id]
		meta.WorkflowID, meta.WorkflowRun, meta.UpdatedAt = w.ID, run, now
		st.TaskMeta[id] = meta
		return nil
	}); err != nil {
		return "", err
	}
	if !w.RequireOwnerAcceptance {
		defer func() { err = errors.Join(err, accept()) }()
	}
	if in.MachineID == "" {
		return "", nil
	}
	role := roles[slices.IndexFunc(roles, func(r assistantwire.CollaborationRole) bool { return r.Role == request.Stages[0].Role })]
	if err := startAgent(ctx, hub, id, in, facts.Title, role); err != nil {
		return why(err), nil
	}
	return "", nil
}

// startAgent starts the first stage's Agent in the task without a message: joining the task is what gives it the stage.
func startAgent(ctx context.Context, hub hubReader, id string, in workflowStart, title string, role assistantwire.CollaborationRole) error {
	body := map[string]any{"machine_id": in.MachineID, "cwd": in.Path, "todo_id": id, "async": true, "name_hint": title}
	for name, v := range map[string]string{"launcher": role.Launcher, "channel": role.Channel, "model": role.Model, "effort": role.Effort} {
		if v != "" {
			body[name] = v
		}
	}
	if role.Launcher == "" {
		body["runtime"] = role.Runtime
	}
	var out json.RawMessage
	return hub.ask(ctx, http.MethodPost, "/api/v1/sessions", nil, body, &out)
}

// recordAcceptance writes who accepts the result as a decision on the task, which is what its supervisor goes by: the
// pipeline has no word for it. A task that is started again with the other answer has the earlier one replaced.
func recordAcceptance(ctx context.Context, hub hubReader, id string, decisions []taskDecision, owner bool) error {
	text := builtin.acceptance
	choice := text.Supervisor
	if owner {
		choice = text.Owner
	}
	body := map[string]string{"question": text.Question, "choice": choice, "reason": text.Reason}
	i := slices.IndexFunc(decisions, func(d taskDecision) bool { return d.Question == text.Question && d.SupersededBy == "" })
	switch {
	case i >= 0 && decisions[i].Choice == choice, i < 0 && !owner:
		return nil
	case i >= 0:
		body["supersedes_id"] = decisions[i].ID
	}
	var out json.RawMessage
	return hub.ask(ctx, http.MethodPost, "/api/v1/tasks/"+url.PathEscape(id)+"/decisions", nil, body, &out)
}

func (t taskFacts) closed() bool { return t.Phase == "done" || t.Phase == "cancelled" }

func (t taskFacts) hasAgent() bool {
	return slices.ContainsFunc(t.Agents, func(a taskAgent) bool {
		return a.SessionID != "" && a.ReleasedAt == "" && a.Dismissed == "" && a.Source != "role-seat"
	})
}

// defaultWorkflow is the default of the project the page shows the task in (projectResolver in the page's model.ts).
func defaultWorkflow(ctx context.Context, hub hubReader, st state, id string, task taskFacts) string {
	ranked := slices.Clone(st.Projects)
	slices.SortStableFunc(ranked, func(a, b project) int {
		if (a.ArchivedAt == "") != (b.ArchivedAt == "") {
			return cmp.Compare(len(a.ArchivedAt), len(b.ArchivedAt))
		}
		return cmp.Or(cmp.Compare(a.Order, b.Order), cmp.Compare(a.ID, b.ID))
	})
	pick := func(match func(project) bool) *project {
		if i := slices.IndexFunc(ranked, match); i >= 0 {
			return &ranked[i]
		}
		return nil
	}
	chosen := st.TaskMeta[id].ProjectID
	if chosen == unfiledProject {
		return ""
	}
	found := pick(func(p project) bool { return chosen != "" && p.ID == chosen })
	seen := map[string]bool{}
	for at, facts := id, task; found == nil && at != "" && !seen[at]; {
		seen[at] = true
		found = pick(func(p project) bool { return slices.Contains(p.RootTodoIDs, at) })
		if at = facts.PartOf; found != nil || at == "" || seen[at] {
			break
		}
		parent, err := readTask(ctx, hub, at)
		if err != nil {
			// A parent that is gone ends the chain, as it does on the page.
			parent = taskAnswer{}
		}
		facts = parent.facts.Task
	}
	for _, direction := range []string{task.Direction, task.Supervisor, task.Origin} {
		if found == nil && direction != "" {
			found = pick(func(p project) bool { return p.DirectionID == direction })
		}
	}
	if found == nil {
		return ""
	}
	return found.DefaultWorkflowID
}
