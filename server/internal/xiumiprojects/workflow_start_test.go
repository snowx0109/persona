package xiumiprojects

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/nwverse/persona/server/internal/assistant/rolepipeline"
	"github.com/nwverse/persona/server/internal/assistantwire"
)

const (
	plansPath   = "/api/v1/todos/t1/plans"
	planStart   = "/api/v1/task-plans/plan1/start"
	startPath   = "/tasks/t1/workflow/start"
	strictStart = `{"workflow_id":"wf_builtin_strict","machine_id":"m1","path":"/src"}`
	quickStart  = `{"workflow_id":"wf_builtin_quick","machine_id":"m1","path":"/src"}`
)

var uuid = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)

// managedHub gives flowHub the manager's own judgement of who takes a stage: an Agent that joins the task keeps the
// current stage only when rolepipeline's dispatch says so, and is released for a new one otherwise.
type managedHub struct {
	*flowHub
	plans []map[string]any
	// started are all sessions there ever were; records are the starts the manager made itself, by session.
	started  []string
	records  map[string]assistantwire.ResolvedLaunchWire
	joined   string
	released []string
}

func newManagedHub(t *testing.T) *managedHub {
	f := &managedHub{flowHub: newFlowHub(t), records: map[string]assistantwire.ResolvedLaunchWire{}}
	f.answers["/api/v1/sessions"] = func(r *http.Request) (int, string) {
		var in map[string]any
		f.decode(r, &in)
		f.sessions = append(f.sessions, in)
		f.join(nil)
		return http.StatusAccepted, `{"session":{}}`
	}
	f.answers[plansPath] = func(r *http.Request) (int, string) {
		var in map[string]any
		f.decode(r, &in)
		f.plans = append(f.plans, in)
		return http.StatusOK, `{"plan":{"id":"plan1"}}`
	}
	f.answers[planStart] = func(*http.Request) (int, string) {
		if f.pipeline != nil {
			// Taking the task over cancels what runs on it.
			f.pipeline.State, f.pipeline.ClosedAt = assistantwire.RolePipelineCancelled, f.now
		}
		f.join(&assistantwire.ResolvedLaunchWire{Runtime: "claude", LegacyLauncher: "claude", Capability: "readonly", Todo: "t1", Machine: "m1", Workdir: "/src"})
		return http.StatusOK, `{"plan":{"id":"plan1","tasks":[{"todo_id":"t1"}]}}`
	}
	f.answers["/api/v1/todos/t1/pipeline"] = func(r *http.Request) (int, string) {
		status, body := f.pipelineRoute(r)
		if r.Method == http.MethodPost && status == http.StatusOK {
			f.dispatch()
			return f.readPipeline()
		}
		return status, body
	}
	return f
}

func (f *managedHub) join(record *assistantwire.ResolvedLaunchWire) {
	f.joined = fmt.Sprintf("s%d", len(f.started)+1)
	f.started = append(f.started, f.joined)
	if record != nil {
		f.records[f.joined] = *record
	}
	f.agents = fmt.Sprintf(`{"machine_id":"m1","session_id":%q,"cwd":"/src","linked_at":"2099-01-01T00:00:00Z"}`, f.joined)
	f.dispatch()
}

// dispatch hands the current stage out as the manager does.
func (f *managedHub) dispatch() {
	if f.pipeline == nil || f.joined == "" || f.pipeline.State != assistantwire.RolePipelineRunning || len(f.pipeline.StageSessions) > 0 {
		return
	}
	h := rolepipeline.NewManagerHost()
	h.AgentFn = func(string) (string, string, string, string, bool) { return "m1", f.joined, "claude", "/src", true }
	h.ConfirmedFn = func(context.Context, string, assistantwire.RolePipelineStage) (any, string, string, error) {
		return nil, "", "", nil
	}
	h.NonGitFn = func(context.Context, string, any) bool { return false }
	h.ObservedModeFn = func(string, string) string { return "" }
	h.CheckWorkerModeFn = func(string, string, string, string) error { return nil }
	h.ResolvedLaunchForFn = func(_, session string) (assistantwire.ResolvedLaunchWire, bool) {
		r, ok := f.records[session]
		return r, ok
	}
	h.ResolveLaunchFn = func(_ context.Context, _ string, d assistantwire.LaunchDraftInput, _ any) (assistantwire.ResolvedLaunchWire, any, error) {
		out := assistantwire.ResolvedLaunchWire{Runtime: "claude", LegacyLauncher: "claude", Workdir: d.Workdir, Machine: "m1", Todo: "t1"}
		if f.pipeline.Stages[f.pipeline.Current].ReadOnly {
			out.Capability = "readonly"
		}
		return out, nil, nil
	}
	plan, err := rolepipeline.PlanStageDispatch(context.Background(), h, "t1", f.pipeline, f.pipeline.Current, f.now)
	if err != nil || plan == nil {
		f.t.Fatalf("dispatch = %+v, %v", plan, err)
	}
	if !plan.Existing {
		f.released = append(f.released, f.joined)
		f.joined = fmt.Sprintf("s%d", len(f.started)+1)
		f.started = append(f.started, f.joined)
	}
	f.takes(f.joined)
}

func TestAReadOnlyFirstStageStartsOneAgent(t *testing.T) {
	f := newManagedHub(t)
	got := f.startOn(strictStart)
	got.must(t, "running: running pending pending | pending")
	if !slices.Equal(f.started, []string{"s1"}) || len(f.released) != 0 || len(f.sessions) != 0 || got.Stages[0].Session == nil || got.Stages[0].Session.SessionID != "s1" {
		t.Fatalf("started %v, released %v, stage %+v", f.started, f.released, got.Stages[0])
	}
	plan := f.plans[0]
	if len(f.plans) != 1 || plan["machine"] != "m1" || plan["cwd"] != "/src" || plan["readonly"] != true || plan["tier"] != "codeinsight" ||
		plan["work_mode"] != "execute" || plan["prompt"] != builtin.firstPrompt || !uuid.MatchString(plan["idempotency_key"].(string)) {
		t.Errorf("plan = %v", plan)
	}

	// The same Agent started as any other session is taken for a writer, which is what a plan is for.
	other := newManagedHub(t)
	other.agents = ""
	other.startOn(`{"workflow_id":"wf_builtin_strict"}`)
	other.join(nil)
	if len(other.started) != 2 || len(other.released) != 1 {
		t.Errorf("a plain session: started %v, released %v", other.started, other.released)
	}

	// A first stage that writes takes a plain session as it is.
	writer := newManagedHub(t)
	writer.startOn(quickStart)
	if len(writer.started) != 1 || len(writer.released) != 0 || len(writer.sessions) != 1 || len(writer.plans) != 0 {
		t.Errorf("a writer: started %v, released %v, plans %v", writer.started, writer.released, writer.plans)
	}
}

func TestATaskWithACriteriaKeepsItsWorkMode(t *testing.T) {
	f := newManagedHub(t)
	f.more = `,"brief":{"work_mode_now":"research"}`
	f.startOn(strictStart)
	if _, ok := f.plans[0]["work_mode"]; ok {
		t.Errorf("plan = %v", f.plans[0])
	}
}

// The first plan gives the task its criteria, which must not make the repeat another request.
func TestAPlannedStartIsRepeatedUnderItsKey(t *testing.T) {
	f := newManagedHub(t)
	f.on(planStart, `{"plan":{"id":"plan1","tasks":[{"todo_id":"t1"}]}}`)
	f.startOn(strictStart)
	f.more = `,"brief":{"work_mode_now":"execute"}`
	f.startOn(strictStart)
	if len(f.plans) != 2 || f.plans[0]["idempotency_key"] != f.plans[1]["idempotency_key"] || f.plans[1]["work_mode"] != "execute" {
		t.Errorf("plans = %v", f.plans)
	}
}

func TestAPlannedAgentThatDoesNotStart(t *testing.T) {
	f := newManagedHub(t)
	f.refuse(plansPath, http.StatusServiceUnavailable, `{"code":"machine_offline"}`)
	got := f.startOn(strictStart)
	got.must(t, "waiting_agent: pending pending pending | pending")
	if got.AgentError != whyOffline || !slices.Contains(got.Actions, "start") || len(got.Recover) != 0 {
		t.Errorf("refused = %+v", got)
	}

	// A plan starts in the background, so its failure is only seen on the task.
	f = newManagedHub(t)
	f.on(planStart, `{"plan":{"id":"plan1","tasks":[{"todo_id":"t1"}]}}`)
	got = f.startOn(strictStart)
	if got.State != runWaitingAgent || got.Reason != reasonStarting || got.AgentError != "" || slices.Contains(got.Actions, "start") {
		t.Errorf("on its way = %+v", got)
	}
	f.more = `,"start_error":"no tmux"`
	if got = f.read(); got.Reason != reasonStartFailed || got.Detail != "no tmux" || !slices.Contains(got.Actions, "start") || len(got.Recover) != 0 {
		t.Errorf("failed = %+v", got)
	}
	f.on(planStart, `{"plan":{"id":"plan1","tasks":[{"todo_id":"t1","error":"the folder is gone"}]}}`)
	if got = f.startOn(strictStart); got.AgentError != whyUnavailable {
		t.Errorf("refused at the start = %+v", got)
	}
}

func TestATaskIsStartedOnceAtATime(t *testing.T) {
	f := newManagedHub(t)
	in, out := make(chan bool), make(chan bool)
	var held atomic.Bool
	join := f.answers["/api/v1/sessions"]
	f.answers["/api/v1/sessions"] = func(r *http.Request) (int, string) {
		if held.CompareAndSwap(false, true) {
			close(in)
			<-out
		}
		return join(r)
	}
	done := make(chan int)
	go func() {
		status, _ := f.call("POST", startPath, quickStart, nil)
		done <- status
	}()
	<-in
	f.refused("POST", startPath, quickStart, http.StatusConflict, "workflow_starting")
	f.refused("POST", "/tasks/none/workflow/start", quickStart, http.StatusNotFound, "not_found")
	close(out)
	if status := <-done; status != http.StatusOK || len(f.sessions) != 1 {
		t.Errorf("first start = %d, sessions %v", status, f.sessions)
	}
	f.refused("POST", startPath, `{"workflow_id":"wf_builtin_quick"}`, http.StatusConflict, "workflow_running")
}

// ops are the operation ids the sessions were asked for under.
func (f *flowHub) ops() (out []string) {
	for _, r := range f.seen {
		if r.URL.Path == "/api/v1/sessions" {
			out = append(out, r.Header.Get("X-Persona-Op-Id"))
		}
	}
	return out
}

func TestAStartWhoseOutcomeIsUnknownIsRepeatedNotDoubled(t *testing.T) {
	f := newFlowHub(t)
	now := time.Date(2030, 1, 2, 12, 0, 0, 0, time.UTC)
	f.s.now = func() time.Time { now = now.Add(time.Second); return now }
	f.refuse("/api/v1/sessions", http.StatusGatewayTimeout, `{"code":"timeout"}`)
	if got := f.startOn(quickStart); got.AgentError != whyTimeout || got.Reason != reasonStarting {
		t.Errorf("timed out = %+v", got)
	}
	f.startOn(quickStart)
	ops := f.ops()
	if len(ops) != 2 || ops[0] != ops[1] || !uuid.MatchString(ops[0]) {
		t.Fatalf("a retry asks under %v", ops)
	}
	// Another folder is another start: the hub refuses one id for two of them.
	f.startOn(strings.Replace(quickStart, "/src", "/other", 1))
	now = now.Add(agentWait)
	f.startOn(quickStart)
	// A refusal is certain, so what follows it is new.
	f.refuse("/api/v1/sessions", http.StatusBadGateway, `{"code":"launcher_missing"}`)
	f.startOn(quickStart)
	if meta, _ := f.s.view(); meta.TaskMeta["t1"].AgentStart != "" {
		t.Errorf("a refused start is still under way: %+v", meta.TaskMeta["t1"])
	}
	f.startOn(quickStart)
	ops = f.ops()
	if ops[2] == ops[0] || ops[3] == ops[0] || ops[4] != ops[3] || ops[5] == ops[4] {
		t.Errorf("operations = %v", ops)
	}
}

func TestAPipelineWhoseStageCouldNotBeHandedOutKeepsItsWorkflow(t *testing.T) {
	const path = "/api/v1/todos/t1/pipeline"
	for name, tc := range map[string]struct {
		stored bool
		status int
		body   string
	}{
		"stored":     {true, http.StatusBadGateway, `{"code":"machine_offline"}`},
		"not stored": {false, http.StatusConflict, `{"code":"pipeline_conflict"}`},
	} {
		f := newFlowHub(t)
		f.agents = `{"machine_id":"m1","session_id":"s1"}`
		f.answers[path] = func(r *http.Request) (int, string) {
			if r.Method == http.MethodPost {
				if tc.stored {
					f.pipelineRoute(r)
				}
				return tc.status, tc.body
			}
			return f.pipelineRoute(r)
		}
		var code struct{ Code string }
		_ = json.Unmarshal([]byte(tc.body), &code)
		f.refused("POST", startPath, `{"workflow_id":"wf_builtin_standard"}`, tc.status, code.Code)
		st, _ := f.s.view()
		if run := st.TaskMeta["t1"].WorkflowRun; (run != nil) != tc.stored {
			t.Errorf("%s: meta = %+v", name, st.TaskMeta["t1"])
		}
		if !tc.stored {
			continue
		}
		got := f.read()
		if got.Workflow == nil || got.Workflow.ID != "wf_builtin_standard" || got.Stages[0].Name != "Implement" || got.Gate == nil {
			t.Errorf("%s: run = %+v", name, got)
		}
		// A pipeline that was there before is not this start's.
		f.pipeline.StageSessions, f.pipeline.Attempts = nil, nil
		f.answers[path] = func(r *http.Request) (int, string) {
			if r.Method == http.MethodPost {
				return http.StatusBadGateway, `{"code":"machine_offline"}`
			}
			return f.pipelineRoute(r)
		}
		f.refused("POST", startPath, `{"workflow_id":"wf_builtin_quick"}`, http.StatusBadGateway, "machine_offline")
		if st, _ = f.s.view(); st.TaskMeta["t1"].WorkflowID != "wf_builtin_standard" {
			t.Errorf("%s: another start took the pipeline over: %+v", name, st.TaskMeta["t1"])
		}
	}
}
