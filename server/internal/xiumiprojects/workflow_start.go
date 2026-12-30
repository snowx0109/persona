package xiumiprojects

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/nwverse/persona/server/internal/apierr"
	"github.com/nwverse/persona/server/internal/assistantwire"
)

// startWait bounds a whole start. It goes on when the page is closed: stopping half way would leave a task that is
// recorded as started without a pipeline, or the other way round.
const startWait = 2 * time.Minute

// agentWait is how long an Agent that was asked for may take to join its task. Until then the start is taken to be under
// way, and asking again only repeats it.
const agentWait = 5 * time.Minute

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

// start puts the task on a workflow. An Agent that joins the task is handed the pipeline's current stage, whichever of
// the two is there first. agentError is why the first Agent did not start; the pipeline waits then.
func (s *workflowService) start(ctx context.Context, hub hubReader, id string, in workflowStart) (agentError string, err error) {
	if _, busy := s.starting.LoadOrStore(id, true); busy {
		return "", &startRefusal{http.StatusConflict, "workflow_starting", "the task is already being started"}
	}
	defer s.starting.Delete(id)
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
	role := roles[slices.IndexFunc(roles, func(r assistantwire.CollaborationRole) bool { return r.Role == request.Stages[0].Role })]
	readOnly := request.Stages[0].ReadOnly
	if in.MachineID != "" && readOnly {
		// First, because a task plan that takes a task over cancels the pipeline it finds there.
		agentError = s.startAgent(ctx, hub, id, in, facts, role, readOnly)
	}
	var made pipelineAnswer
	failed := hub.ask(ctx, http.MethodPost, pipelinePath(id), nil, request, &made)
	if failed == nil && made.Pipeline == nil {
		failed = errors.New("the pipeline was started without an answer")
	}
	if failed != nil {
		// The pipeline is stored before its first stage is handed out, so one whose stage could not be is there all the same.
		stored, err := readPipeline(context.WithoutCancel(ctx), hub, id)
		if err != nil || stored == nil || !stored.Pipeline.madeBy(request, now) {
			return agentError, failed
		}
		made = *stored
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
		return agentError, errors.Join(failed, err)
	}
	if !w.RequireOwnerAcceptance {
		defer func() { err = errors.Join(err, accept()) }()
	}
	if failed == nil && in.MachineID != "" && !readOnly {
		agentError = s.startAgent(ctx, hub, id, in, facts, role, readOnly)
	}
	return agentError, failed
}

// madeBy: the pipeline came from request and was not there before it.
func (p *pipelineDoc) madeBy(request assistantwire.RolePipelineStartRequest, before *pipelineAnswer) bool {
	return p.active() && (before == nil || p.createdAt() != before.Pipeline.createdAt()) &&
		slices.EqualFunc(p.Stages, request.Stages, func(a, b assistantwire.RolePipelineStage) bool {
			return a.ID == b.ID && a.Kind == b.Kind && a.Role == b.Role
		})
}

// startAgent starts the Agent that takes the first stage and says why it could not.
func (s *workflowService) startAgent(ctx context.Context, hub hubReader, id string, in workflowStart, task taskFacts, role assistantwire.CollaborationRole, readOnly bool) string {
	at := s.stamp()
	if _, err := s.change(func(st *state, _ string) error {
		meta := st.TaskMeta[id]
		if task.agentStarting(meta, s.now()) {
			at = meta.AgentStart
		}
		meta.AgentStart = at
		st.TaskMeta[id] = meta
		return nil
	}); err != nil {
		return whyUnavailable
	}
	begin := startSession
	if readOnly {
		begin = startPlanned
	}
	err := begin(ctx, hub, id, at, in, task, role)
	if err == nil {
		return ""
	}
	if why(err) != whyTimeout {
		// It is certain that nothing started, so the next one is a start of its own.
		_, _ = s.change(func(st *state, _ string) error {
			meta := st.TaskMeta[id]
			meta.AgentStart = ""
			st.setTaskMeta(id, meta)
			return nil
		})
	}
	return why(err)
}

func (s *workflowService) stamp() string { return s.now().UTC().Format(time.RFC3339Nano) }

// agentStarting: the first Agent was asked for and has neither joined the task nor failed to.
func (t taskFacts) agentStarting(meta taskMeta, now time.Time) bool {
	at, err := time.Parse(time.RFC3339Nano, meta.AgentStart)
	return err == nil && now.Sub(at) < agentWait && t.StartError == "" && !slices.ContainsFunc(t.Agents, func(a taskAgent) bool {
		joined, err := time.Parse(time.RFC3339Nano, a.LinkedAt)
		return err != nil || !joined.Before(at)
	})
}

// startSession starts the Agent in the task without a message: joining the task is what gives it the stage.
func startSession(ctx context.Context, hub hubReader, id, at string, in workflowStart, task taskFacts, role assistantwire.CollaborationRole) error {
	body := map[string]any{"machine_id": in.MachineID, "cwd": in.Path, "todo_id": id, "async": true, "name_hint": task.Title}
	for name, v := range map[string]string{"launcher": role.Launcher, "channel": role.Channel, "model": role.Model, "effort": role.Effort} {
		if v != "" {
			body[name] = v
		}
	}
	if role.Launcher == "" {
		body["runtime"] = role.Runtime
	}
	hub.op = operation(id, at, body)
	var out json.RawMessage
	return hub.ask(ctx, http.MethodPost, "/api/v1/sessions", nil, body, &out)
}

// startPlanned starts a read-only Agent through a task plan. Only a start the manager made itself is on its record as
// read-only; the pipeline would take one made any other way for a writer, release it and start a second Agent.
func startPlanned(ctx context.Context, hub hubReader, id, at string, in workflowStart, task taskFacts, role assistantwire.CollaborationRole) error {
	body := map[string]any{"machine": in.MachineID, "cwd": in.Path, "workspace": map[string]string{"mode": "none"},
		"readonly": true, "tier": strings.TrimPrefix(string(role.Role), "@"), "prompt": builtin.firstPrompt}
	if mode := task.Brief.WorkMode; mode == "" || mode == assistantwire.WorkModeExecute {
		// A read-only plan makes the task an investigation unless it says otherwise, and later stages do write. One that
		// already has another mode keeps it.
		body["work_mode"] = assistantwire.WorkModeExecute
	}
	body["idempotency_key"] = operation(id, at, body)
	var made, started struct {
		Plan struct {
			ID    string `json:"id"`
			Tasks []struct {
				Error string `json:"error"`
			} `json:"tasks"`
		} `json:"plan"`
	}
	if err := hub.ask(ctx, http.MethodPost, "/api/v1/todos/"+url.PathEscape(id)+"/plans", nil, body, &made); err != nil {
		return err
	}
	if made.Plan.ID == "" {
		return errors.New("the plan was made without an answer")
	}
	if err := hub.ask(ctx, http.MethodPost, "/api/v1/task-plans/"+url.PathEscape(made.Plan.ID)+"/start", nil, struct{}{}, &started); err != nil {
		return err
	}
	for _, t := range started.Plan.Tasks {
		if t.Error != "" {
			return errors.New(t.Error)
		}
	}
	return nil
}

// operation names one start by what it asks for, in the UUID form the hub takes.
func operation(id, at string, body map[string]any) string {
	// The keys of a map are written in order, and what is in this one always encodes.
	raw, _ := json.Marshal(body)
	sum := sha256.Sum256(fmt.Appendf(nil, "xiumi-start\n%s\n%s\n%s", id, at, raw))
	sum[6], sum[8] = sum[6]&0x0f|0x80, sum[8]&0x3f|0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", sum[:4], sum[4:6], sum[6:8], sum[8:10], sum[10:16])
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
