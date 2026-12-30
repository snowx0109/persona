package xiumiprojects

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"time"

	"github.com/nwverse/persona/server/internal/apierr"
	"github.com/nwverse/persona/server/internal/assistantwire"
)

// Where a task's workflow is. The pipeline's own states are finer and leave out what the task adds to them.
const (
	runNotStarted   = "not_started"
	runWaitingAgent = "waiting_agent" // it needs an Agent in the task before anything can happen
	runRunning      = "running"
	runPaused       = "paused"  // the task waits for something outside, or its supervisor took over
	runBlocked      = "blocked" // it goes on once the owner did something
	runReviewing    = "reviewing"
	runWaitingOwner = "waiting_owner"
	runCompleted    = "completed"
	runCancelled    = "cancelled"
	runUnavailable  = "unavailable"
)

const (
	stagePending      = "pending"
	stageRunning      = "running"
	stagePassed       = "passed"
	stageRejected     = "rejected"
	stageWaitingOwner = "waiting_owner"
	stageCancelled    = "cancelled"
	// gateClosed: the task was closed without the owner's acceptance.
	gateClosed = "closed"
)

// Why a run is in its state, where the pipeline has no word for it.
const (
	reasonEarlyCheck   = "early_check" // the supervisor asks for the owner's look while stages are left
	reasonQuestion     = "question"    // the supervisor asked the owner something
	reasonStageBlocked = "stage_blocked"
	reasonStarting     = "starting"     // the first Agent was asked for
	reasonStartFailed  = "start_failed" // and did not come up; Detail says why
)

// Where the work goes next.
const (
	toStage  = "stage"
	toOwner  = "owner"
	toFinish = "finish"
)

const (
	actionStart    = "start"
	actionResume   = "resume"
	actionCancel   = "cancel"
	actionDispatch = "dispatch"
)

// doneByReview is who closed a task that a review closed.
const doneByReview = "review"

// workflowRunView is GET /api/v1/xiumi/tasks/{id}/workflow. State always says something: a pipeline that cannot be read is
// unavailable with the reason, never a failed request.
type workflowRunView struct {
	TaskID string `json:"task_id"`
	State  string `json:"state"`
	// Reason is why there is nothing to show (whyOff and the others), or the pipeline's own state where it says more
	// than State. Detail is the pipeline's sentence about it.
	Reason string `json:"reason,omitempty"`
	Detail string `json:"detail,omitempty"`

	Workflow  *runWorkflow   `json:"workflow,omitempty"`
	Revision  int64          `json:"revision,omitempty"`
	Rounds    int            `json:"rounds"`
	MaxRounds int            `json:"max_rounds"`
	Stages    []runStage     `json:"stages"`
	Gate      *acceptanceRun `json:"gate,omitempty"`
	Next      *nextStep      `json:"next,omitempty"`
	// Actions are what can be done to the workflow now, and Recover the recoveries the pipeline suggests.
	Actions []string                                 `json:"actions"`
	Recover []assistantwire.RolePipelineRecoveryKind `json:"recover"`
	// HasAgent: an Agent is in the task, so a start needs no computer.
	HasAgent bool `json:"has_agent,omitempty"`
	// AgentError is set by a start whose first Agent did not come up.
	AgentError string `json:"agent_error,omitempty"`
	// Available is what the task can be started on, while nothing runs.
	Available *workflowList `json:"available,omitempty"`
}

// runWorkflow is the workflow the task was started on, as it was then. It is absent for a pipeline from elsewhere.
type runWorkflow struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Builtin bool   `json:"builtin,omitempty"`
}

type runStage struct {
	ID       string                                  `json:"id"`
	Name     string                                  `json:"name,omitempty"`
	Kind     assistantwire.RolePipelineStageKind     `json:"kind"`
	Role     string                                  `json:"role"`
	ReadOnly bool                                    `json:"readonly,omitempty"`
	Contract assistantwire.RolePipelineStageContract `json:"contract"`
	State    string                                  `json:"state"`
	Current  bool                                    `json:"current,omitempty"`
	// Session is the Agent that has or last had the stage, with what it runs on.
	Session *sessionRef `json:"session,omitempty"`
	Agent   string      `json:"agent,omitempty"`
	Model   string      `json:"model,omitempty"`
	// Reworks is how often the stage got its work back, and Rejections how often it sent work back.
	Reworks    int `json:"reworks,omitempty"`
	Rejections int `json:"rejections,omitempty"`
	// What the stage last handed on.
	Verdict  string   `json:"verdict,omitempty"`
	Head     string   `json:"head,omitempty"`
	Artifact string   `json:"artifact,omitempty"`
	Summary  string   `json:"summary,omitempty"`
	Findings []string `json:"findings,omitempty"`
	At       string   `json:"at,omitempty"`
}

// acceptanceRun is the owner's acceptance after the last stage. Checking: the supervisor looks at the result first, which the
// owner need not wait for. BySupervisor: it was the supervisor that closed the task, and not the hub by itself.
type acceptanceRun struct {
	State        string `json:"state"`
	Checking     bool   `json:"checking,omitempty"`
	BySupervisor bool   `json:"by_supervisor,omitempty"`
}

// nextStep is what follows the current stage: To with Stage when it passes, and RejectTo with RejectStage when its
// verdict is "changes".
type nextStep struct {
	To          string `json:"to"`
	Stage       string `json:"stage,omitempty"`
	RejectTo    string `json:"reject_to,omitempty"`
	RejectStage string `json:"reject_stage,omitempty"`
}

// pipelineAnswer is the pipeline route's reply.
type pipelineAnswer struct {
	Pipeline *pipelineDoc                       `json:"pipeline"`
	Summary  *assistantwire.RolePipelineSummary `json:"summary"`
}

type pipelineDoc struct{ assistantwire.RolePipeline }

func pipelinePath(id string) string { return "/api/v1/todos/" + url.PathEscape(id) + "/pipeline" }

// readPipeline is the task's pipeline, nil when it has none.
func readPipeline(ctx context.Context, hub hubReader, id string) (*pipelineAnswer, error) {
	ctx, stop := context.WithTimeout(ctx, taskWait)
	defer stop()
	var out pipelineAnswer
	err := hub.get(ctx, pipelinePath(id), nil, &out)
	var no *refusal
	if errors.As(err, &no) && no.code == "pipeline_not_found" || err == nil && out.Pipeline == nil {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	// The stages are walked by index below.
	if p := out.Pipeline; p.Current < 0 || p.Current >= len(p.Stages) {
		return nil, errors.New("the pipeline is at a stage it does not have")
	}
	return &out, nil
}

func (p *pipelineDoc) createdAt() string { return p.CreatedAt.UTC().Format(time.RFC3339Nano) }

func (p *pipelineDoc) active() bool {
	return p.State != assistantwire.RolePipelineCancelled && p.State != assistantwire.RolePipelineCompleted &&
		p.ClosedAt.IsZero() && p.ArchivedAt.IsZero()
}

// untouched: no Agent has been given a stage yet.
func (p *pipelineDoc) untouched() bool {
	return len(p.Attempts) == 0 && len(p.StageSessions) == 0 && p.Delivery == nil && p.PersonalTurn == nil &&
		!slices.ContainsFunc(p.Stages, func(s assistantwire.RolePipelineStage) bool { return len(s.VerifySeats) > 0 })
}

func (p *pipelineDoc) contracts() []assistantwire.RolePipelineStageContract {
	out := make([]assistantwire.RolePipelineStageContract, len(p.Stages))
	for i, s := range p.Stages {
		out[i] = s.Contract
	}
	return out
}

func (s *workflowService) serveRun(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !refPattern.MatchString(id) {
		apierr.WriteCode(w, http.StatusBadRequest, "invalid_request", invalid("the task is not a valid id"))
		return
	}
	sendJSON(w, s.run(r.Context(), s.hub(w, r), id))
}

func (s *workflowService) run(ctx context.Context, hub hubReader, id string) workflowRunView {
	var task taskAnswer
	var pipeline *pipelineAnswer
	var taskErr, pipelineErr error
	each(2, func(i int) {
		if i == 0 {
			task, taskErr = readTask(ctx, hub, id)
		} else {
			pipeline, pipelineErr = readPipeline(ctx, hub, id)
		}
	})
	out := workflowRunView{TaskID: id, State: runUnavailable, Stages: []runStage{}, Actions: []string{},
		Recover: []assistantwire.RolePipelineRecoveryKind{}, HasAgent: task.facts.Task.hasAgent()}
	st, err := s.view()
	var no *refusal
	switch {
	case taskErr != nil:
		out.Reason = why(taskErr)
		return out
	case errors.As(pipelineErr, &no) && no.code == "collaboration_roles_off":
		out.Reason = whyOff
		return out
	case errors.As(pipelineErr, &no) && no.status == http.StatusNotFound:
		// The task is there, so it is the route that is not.
		out.Reason = whyOutdated
		return out
	case pipelineErr != nil:
		out.Reason = why(pipelineErr)
		return out
	}
	// A workflow file that cannot be read takes the names away and what can be started, not the pipeline.
	if pipeline != nil {
		out.project(task.facts.Task, *pipeline, st.TaskMeta[id])
	} else {
		out.State = runNotStarted
	}
	if out.State == runWaitingAgent {
		switch {
		case task.facts.Task.StartError != "":
			out.Reason, out.Detail = reasonStartFailed, task.facts.Task.StartError
		case task.facts.Task.agentStarting(st.TaskMeta[id], s.now()):
			out.Reason = reasonStarting
			return out
		}
	}
	if err == nil && !task.facts.Task.closed() && (pipeline == nil || !pipeline.Pipeline.active() || out.State == runWaitingAgent) {
		roles, missing := readRoles(ctx, hub)
		list := listWorkflows(st, roles, missing)
		out.Available = &list
		if missing == "" {
			out.Actions = append([]string{actionStart}, out.Actions...)
		}
	}
	return out
}

// project fills in the view of a pipeline that exists.
func (v *workflowRunView) project(task taskFacts, in pipelineAnswer, meta taskMeta) {
	p, sum := in.Pipeline, in.Summary
	if sum == nil {
		sum = &assistantwire.RolePipelineSummary{}
	}
	var names map[string]string
	required := false
	if run := meta.WorkflowRun; run != nil && run.PipelineCreatedAt == p.createdAt() {
		names, required = run.StageNames, run.RequireOwnerAcceptance
		v.Workflow = &runWorkflow{ID: meta.WorkflowID, Name: run.Name, Builtin: isBuiltin(meta.WorkflowID)}
	}
	// A supervisor that accepted the work and left the last look to the owner asks for it whatever the workflow said.
	asked := task.Supervision != nil && task.Supervision.State == "user_check"
	v.Revision, v.Rounds, v.MaxRounds, v.Detail = p.Revision, p.ReworkRounds, p.MaxReworkRounds, sum.HumanReason
	v.State, v.Reason = p.runState(task, sum, required, asked)
	v.Stages = make([]runStage, len(p.Stages))
	for i := range p.Stages {
		v.Stages[i] = p.stage(i, sum, v.State)
		v.Stages[i].Name = names[v.Stages[i].ID]
	}
	v.gate(task, required, asked)
	v.next(p, required)
	if !p.active() || task.closed() {
		return
	}
	// Each of these is offered only where the pipeline's own route takes it.
	if p.State == assistantwire.RolePipelineNeedsUser && p.Delivery == nil && slices.Contains(sum.SuggestedActions, assistantwire.RolePipelineRecoveryActionRetryStage) {
		v.Actions = append(v.Actions, actionResume)
	}
	if p.Stages[p.Current].PersonalAgent != nil && p.PersonalTurn != nil && p.PersonalTurn.ID == "" {
		v.Actions = append(v.Actions, actionDispatch)
	}
	if p.State != assistantwire.RolePipelinePendingReview {
		v.Actions = append(v.Actions, actionCancel)
	}
	if v.State == runRunning && v.Reason == "" || v.State == runWaitingAgent {
		// Nothing is wrong, and starting a stage again would interrupt an Agent at work; or there is no Agent to do it.
		return
	}
	for _, kind := range sum.SuggestedActions {
		// Passing a check nobody made is not offered here: it would look like a review that passed.
		if kind.Valid() && kind != assistantwire.RolePipelineRecoveryKindSkipReview {
			v.Recover = append(v.Recover, kind)
		}
	}
}

func (p *pipelineDoc) runState(task taskFacts, sum *assistantwire.RolePipelineSummary, required, asked bool) (state, reason string) {
	effective := sum.EffectiveState
	if effective == "" {
		effective = assistantwire.RolePipelineEffectiveState(p.State)
	}
	switch {
	case task.Phase == "done":
		return runCompleted, ""
	case task.Phase == "cancelled":
		return runCancelled, ""
	case p.active() && effective == assistantwire.RolePipelineEffectiveStateNeedsUser:
		// The pipeline puts an open question before everything else, and the task's card says the same.
		return runBlocked, p.blockedReason(reasonQuestion)
	case p.active() && p.HandedOffToSupervisor && effective == assistantwire.RolePipelineEffectiveStateBlocked:
		return runBlocked, p.blockedReason(reasonStageBlocked)
	case asked && p.active() && p.State != assistantwire.RolePipelinePendingReview:
		return runWaitingOwner, reasonEarlyCheck
	case asked:
		return runWaitingOwner, ""
	case p.State == assistantwire.RolePipelineCompleted:
		return runCompleted, ""
	case !p.active():
		return runCancelled, p.ClosedReason
	case p.State == assistantwire.RolePipelinePendingReview && required:
		return runWaitingOwner, ""
	case p.State == assistantwire.RolePipelinePendingReview:
		return runReviewing, ""
	case p.HandedOffToSupervisor:
		return runPaused, "supervisor"
	case effective == assistantwire.RolePipelineEffectiveStateTaskWaiting:
		return runPaused, string(effective)
	case p.untouched() && p.State != assistantwire.RolePipelineNeedsUser && !task.hasAgent():
		return runWaitingAgent, ""
	}
	switch effective {
	case assistantwire.RolePipelineEffectiveStateBlocked:
		return runBlocked, p.blockedReason(reasonStageBlocked)
	case assistantwire.RolePipelineEffectiveStateReceiptMissing, assistantwire.RolePipelineEffectiveStateInterrupted,
		assistantwire.RolePipelineEffectiveStateUsageLimit, assistantwire.RolePipelineEffectiveStateFailed:
		// The manager retries these by itself first, and says when it needs the owner.
		if sum.OwnerActionRequired == nil || *sum.OwnerActionRequired {
			return runBlocked, string(effective)
		}
		return runRunning, string(effective)
	}
	return runRunning, ""
}

// blockedReason tells a check that has no more rounds to send the work back from any other reason to stop.
func (p *pipelineDoc) blockedReason(other string) string {
	if n := len(p.Attempts); n > 0 {
		last := p.Attempts[n-1]
		if last.StageIndex == p.Current && last.Accepted && last.Verdict == assistantwire.RoleVerdictChanges {
			return "rounds_used_up"
		}
	}
	return other
}

func (p *pipelineDoc) stage(i int, sum *assistantwire.RolePipelineSummary, state string) runStage {
	s := p.Stages[i]
	out := runStage{ID: string(s.ID), Kind: s.Kind, Role: string(s.Role), ReadOnly: s.ReadOnly, Contract: s.Contract,
		Agent: s.Runtime, Model: s.Model, State: stagePending}
	done, sentBack := i < p.Current, false
	if i < len(sum.Stages) {
		done, sentBack = sum.Stages[i].Done, sum.Stages[i].SentBack
	}
	ended := state == runCompleted || state == runCancelled
	passed := p.State == assistantwire.RolePipelinePendingReview || p.State == assistantwire.RolePipelineCompleted
	out.Current = i == p.Current && !ended && !passed
	switch {
	case out.Current && state == runBlocked:
		out.State = stageWaitingOwner
	case out.Current && state != runWaitingAgent:
		out.State = stageRunning
	case out.Current:
	case sentBack:
		out.State = stageRejected
	case done, passed:
		out.State = stagePassed
	case ended:
		out.State = stageCancelled
	}
	for _, r := range p.Reworks {
		if r.ToStage == i {
			out.Reworks++
		}
		if r.FromStage == i {
			out.Rejections++
		}
	}
	for _, session := range slices.Backward(p.StageSessions) {
		if session.StageIndex == i && session.SessionID != "" {
			out.Session = &sessionRef{string(session.MachineID), string(session.SessionID)}
			out.Agent, out.Model = first(session.Agent, out.Agent), first(session.Model, out.Model)
			break
		}
	}
	for _, seat := range s.VerifySeats {
		if out.Session == nil && seat.SessionID != "" {
			out.Session = &sessionRef{string(seat.MachineID), string(seat.SessionID)}
		}
	}
	for _, a := range slices.Backward(p.Attempts) {
		if a.StageIndex == i && a.Accepted {
			out.Verdict, out.Head, out.Artifact, out.Summary, out.Findings = a.Verdict, a.Head, a.ArtifactRef, a.Summary, a.Findings
			out.At = a.At.UTC().Format(time.RFC3339)
			break
		}
	}
	return out
}

func (v *workflowRunView) gate(task taskFacts, required, asked bool) {
	if !required && !asked {
		return
	}
	v.Gate = &acceptanceRun{State: stagePending}
	switch v.State {
	case runWaitingOwner:
		v.Gate.State = stageWaitingOwner
		v.Gate.Checking = !asked && task.Supervisor != ""
	case runCompleted:
		switch {
		case task.Phase != "done":
		case task.ownerAccepted():
			v.Gate.State = stagePassed
		default:
			v.Gate.State, v.Gate.BySupervisor = gateClosed, task.DoneBy == doneByReview
		}
	case runCancelled:
		v.Gate.State = stageCancelled
	}
}

// ownerAccepted: the owner closed the task or passed the check they were asked for. A pass is recorded as a review too, so
// it is told from the supervisor's own closing by that review having asked for the owner.
func (t taskFacts) ownerAccepted() bool {
	if t.DoneBy != doneByReview || t.Supervision == nil {
		return t.DoneBy == ""
	}
	n := len(t.Supervision.Reviews)
	return n > 0 && t.Supervision.Reviews[n-1].Verdict == "accepted" && t.Supervision.Reviews[n-1].UserCheck
}

func (v *workflowRunView) next(p *pipelineDoc, required bool) {
	finish := toFinish
	if required {
		finish = toOwner
	}
	switch v.State {
	case runCompleted, runCancelled:
		return
	}
	if p.State == assistantwire.RolePipelinePendingReview || p.State == assistantwire.RolePipelineCompleted {
		v.Next = &nextStep{To: toFinish}
		return
	}
	v.Next = &nextStep{To: finish}
	if i := p.Current + 1; i < len(p.Stages) {
		v.Next.To, v.Next.Stage = toStage, string(p.Stages[i].ID)
	}
	if !p.Stages[p.Current].Contract.Verdict {
		return
	}
	v.Next.RejectTo = toOwner
	if p.ReworkRounds < p.MaxReworkRounds {
		v.Next.RejectTo, v.Next.RejectStage = toStage, string(p.Stages[rejectStage(p.contracts(), p.Current)].ID)
	}
}
