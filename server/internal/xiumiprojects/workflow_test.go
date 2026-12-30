package xiumiprojects

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/nwverse/persona/server/internal/assistant/rolepipeline"
	"github.com/nwverse/persona/server/internal/assistantwire"
)

const testRoles = `{"roles":[
	{"role":"@dev","name":"Developer","kind":"implement","pipeline_kind":"implement","runtime":"claude","launcher":"claude-a","model":"m-dev","readonly":false},
	{"role":"@codeinsight","name":"Reader","kind":"investigate","pipeline_kind":"investigate","runtime":"claude","model":"m-read","readonly":true},
	{"role":"@review","name":"Reviewer","kind":"review","pipeline_kind":"review","runtime":"codex","model":"m-review","readonly":true}]}`

const testHead = "0123456789abcdef0123456789abcdef01234567"

// flowHub is a hub whose pipeline route follows the pipeline's own rules, so what a workflow is compiled to and what is
// read back are held to them. now moves one minute with every step.
type flowHub struct {
	*fakeHub
	s         *Service
	h         http.Handler
	now       time.Time
	pipeline  *assistantwire.RolePipeline
	phase     string
	agents    string
	more      string
	decisions []map[string]string
	sessions  []map[string]any
	posted    []assistantwire.RolePipelineStartRequest
	// facts are what the manager knows of the task beside the pipeline.
	facts rolepipeline.TaskFacts
}

func newFlowHub(t *testing.T) *flowHub {
	f := &flowHub{fakeHub: newFakeHub(t), now: time.Date(2030, 1, 2, 12, 0, 0, 0, time.UTC), phase: "idle"}
	f.s = NewHandler(t.TempDir())
	f.h = f.s.Workflows(f)
	f.on("/api/v1/assistant/collaboration-roles", testRoles)
	f.answers["/api/v1/tasks/t1"] = func(*http.Request) (int, string) {
		list, _ := json.Marshal(f.decisions)
		return http.StatusOK, fmt.Sprintf(`{"task":{"id":"t1","title":"Ship it","phase":%q,"agents":[%s]%s},"decisions":%s}`, f.phase, f.agents, f.more, list)
	}
	f.answers["/api/v1/tasks/t1/decisions"] = func(r *http.Request) (int, string) {
		var in map[string]string
		f.decode(r, &in)
		in["id"] = fmt.Sprintf("dec_%d", len(f.decisions))
		for _, d := range f.decisions {
			if d["id"] == in["supersedes_id"] {
				d["superseded_by"] = in["id"]
			}
		}
		f.decisions = append(f.decisions, in)
		return http.StatusOK, `{"inserted":true}`
	}
	f.answers["/api/v1/sessions"] = func(r *http.Request) (int, string) {
		var in map[string]any
		f.decode(r, &in)
		f.sessions = append(f.sessions, in)
		return http.StatusAccepted, `{"session_id":"s1"}`
	}
	f.answers["/api/v1/todos/t1/pipeline"] = f.pipelineRoute
	return f
}

func (f *flowHub) decode(r *http.Request, into any) {
	raw, err := io.ReadAll(r.Body)
	if err == nil {
		err = json.Unmarshal(raw, into)
	}
	if err != nil {
		f.t.Errorf("%s %s %s: %v", r.Method, r.URL.Path, raw, err)
	}
}

func (f *flowHub) pipelineRoute(r *http.Request) (int, string) {
	if r.Method == http.MethodPost {
		var in assistantwire.RolePipelineStartRequest
		f.decode(r, &in)
		f.posted = append(f.posted, in)
		var roles assistantwire.CollaborationRolesResponse
		_ = json.Unmarshal([]byte(testRoles), &roles)
		f.now = f.now.Add(time.Minute)
		p, err := rolepipeline.Normalize("t1", in.Title, in, 2, f.now, roles.Roles)
		if err != nil {
			return http.StatusBadRequest, fmt.Sprintf(`{"error":%q,"code":"pipeline_invalid"}`, err)
		}
		p.State, p.Revision = assistantwire.RolePipelineRunning, 1
		f.pipeline = p
	}
	return f.readPipeline()
}

func (f *flowHub) readPipeline() (int, string) {
	if f.pipeline == nil {
		return http.StatusNotFound, `{"error":"no pipeline","code":"pipeline_not_found"}`
	}
	body, _ := json.Marshal(assistantwire.RolePipelineResponse{Pipeline: f.pipeline, Summary: rolepipeline.SummaryWithFacts(f.pipeline, nil, f.now, f.facts)})
	return http.StatusOK, string(body)
}

// takes puts the current stage in the hands of a session, and report is that session's receipt for it.
func (f *flowHub) takes(session string) {
	f.pipeline.StageSessions = append(f.pipeline.StageSessions, assistantwire.RolePipelineStageSession{
		StageIndex: f.pipeline.Current, MachineID: "m1", SessionID: assistantwire.RolePipelineSessionID(session), Agent: "claude", At: f.now,
	})
}

func (f *flowHub) report(in assistantwire.RolePipelineReceipt) {
	f.t.Helper()
	f.now = f.now.Add(time.Minute)
	in.StageIndex, in.Kind = f.pipeline.Current, cmpOrDone(in.Kind)
	got, err := rolepipeline.Decide(f.pipeline, in, f.now)
	if err != nil || !got.Accepted && got.State != assistantwire.RolePipelineNeedsUser {
		f.t.Fatalf("receipt %+v = %+v, %v", in, got, err)
	}
}

func cmpOrDone(k assistantwire.RoleReceiptKind) assistantwire.RoleReceiptKind {
	if k == "" {
		return assistantwire.RoleReceiptDone
	}
	return k
}

func (f *flowHub) call(method, path, body string, out any) (int, string) {
	f.t.Helper()
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(method, "/api/v1/xiumi"+path, strings.NewReader(body))
	req.Header.Set("X-Persona-Op-Id", "op1")
	f.h.ServeHTTP(rec, req.WithContext(context.WithValue(req.Context(), callerKey{}, "owner")))
	var code struct {
		Code string `json:"code"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &code); err != nil {
		f.t.Fatalf("%s %s = %d %q", method, path, rec.Code, rec.Body)
	}
	if out != nil && rec.Code == http.StatusOK {
		if err := json.Unmarshal(rec.Body.Bytes(), out); err != nil {
			f.t.Fatal(err)
		}
	}
	return rec.Code, code.Code
}

func (f *flowHub) refused(method, path, body string, status int, code string) {
	f.t.Helper()
	if got, name := f.call(method, path, body, nil); got != status || name != code {
		f.t.Errorf("%s %s %s = %d %q, want %d %q", method, path, body, got, name, status, code)
	}
}

func (f *flowHub) write(method, path, body string) answer {
	f.t.Helper()
	var out answer
	if status, code := f.call(method, path, body, &out); status != http.StatusOK {
		f.t.Fatalf("%s %s %s = %d %s", method, path, body, status, code)
	}
	return out
}

func (f *flowHub) list() workflowList {
	f.t.Helper()
	var out workflowList
	if status, code := f.call("GET", "/workflows", "", &out); status != http.StatusOK {
		f.t.Fatalf("workflows = %d %s", status, code)
	}
	return out
}

func (f *flowHub) startOn(body string) workflowRunView {
	f.t.Helper()
	var out workflowRunView
	if status, code := f.call("POST", "/tasks/t1/workflow/start", body, &out); status != http.StatusOK {
		f.t.Fatalf("start %s = %d %s", body, status, code)
	}
	return out
}

func (f *flowHub) read() workflowRunView {
	f.t.Helper()
	var out workflowRunView
	if status, code := f.call("GET", "/tasks/t1/workflow", "", &out); status != http.StatusOK {
		f.t.Fatalf("read = %d %s", status, code)
	}
	return out
}

// says is a run in one line: its state, each stage's, and the gate's.
func (v workflowRunView) says() string {
	words := []string{v.State + ":"}
	for _, s := range v.Stages {
		words = append(words, s.State)
	}
	if v.Gate != nil {
		words = append(words, "| "+v.Gate.State)
	}
	return strings.Join(words, " ")
}

func (v workflowRunView) must(t *testing.T, want string) {
	t.Helper()
	if v.says() != want {
		t.Errorf("run = %q (%s), want %q", v.says(), v.Reason, want)
	}
}

func TestBuiltinWorkflowsStartOnTheOwnersRoles(t *testing.T) {
	f := newFlowHub(t)
	got := f.list()
	want := map[string]string{
		"wf_builtin_standard": "@dev @review", "wf_builtin_strict": "@codeinsight @dev @review", "wf_builtin_quick": "@dev @review",
	}
	if len(got.Workflows) != len(want) || len(got.Roles) != 3 || got.RolesMissing != "" {
		t.Fatalf("workflows = %+v", got)
	}
	for _, w := range got.Workflows {
		var roles []string
		for _, s := range w.Stages {
			roles = append(roles, s.RunsAs)
		}
		if !w.Builtin || strings.Join(roles, " ") != want[w.ID] {
			t.Errorf("%s runs as %v, want %s", w.ID, roles, want[w.ID])
		}
		full, _ := (&state{}).findWorkflow(w.ID)
		request, err := full.compile("Ship it", got.Roles)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := rolepipeline.Normalize("t1", "Ship it", request, 2, f.now, got.Roles); err != nil {
			t.Errorf("%s is refused by the pipeline: %v", w.ID, err)
		}
	}
	f.on("/api/v1/assistant/collaboration-roles", `{"roles":[]}`)
	if got := f.list(); got.RolesMissing != "off" || got.Roles == nil || got.Workflows[0].Stages[0].RunsAs != "" {
		t.Errorf("switched off = %+v", got)
	}
	f.refuse("/api/v1/assistant/collaboration-roles", http.StatusServiceUnavailable, `{"code":"assistant_offline"}`)
	if got := f.list(); got.RolesMissing != whyOffline || len(got.Workflows) != 3 {
		t.Errorf("offline = %+v", got)
	}
}

func TestAMissingRoleIsReplacedByTheClosestOne(t *testing.T) {
	roles := func(list string) []assistantwire.CollaborationRole {
		var out []assistantwire.CollaborationRole
		if err := json.Unmarshal([]byte(list), &out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	maker := `{"role":"@build","kind":"implement","runtime":"claude","model":"a"}`
	for name, tc := range map[string]struct{ roles, want string }{
		"another model checks": {`[` + maker + `,{"role":"@same","kind":"review","runtime":"claude","model":"a","readonly":true},
			{"role":"@other","kind":"review","runtime":"codex","model":"b","readonly":true}]`, "@build @other"},
		"a writer can check":        {`[` + maker + `]`, "@build @build"},
		"a reader cannot implement": {`[{"role":"@reader","kind":"review","runtime":"codex","readonly":true}]`, "- @reader"},
	} {
		w, _ := (&state{}).findWorkflow("wf_builtin_standard")
		var got []string
		for _, r := range resolveRoles(w, roles(tc.roles)) {
			if r == nil {
				got = append(got, "-")
			} else {
				got = append(got, string(r.Role))
			}
		}
		if strings.Join(got, " ") != tc.want {
			t.Errorf("%s: %v, want %s", name, got, tc.want)
		}
	}
}

func TestWorkflowsAreCopiedChangedAndDeleted(t *testing.T) {
	f := newFlowHub(t)
	made := f.write("POST", "/workflows", `{"clone_of":"wf_builtin_strict","name":"Ours"}`)
	copied, ok := made.State.findWorkflow(made.ID)
	if !ok || copied.Name != "Ours" || len(copied.Stages) != 3 || copied.Stages[2].OnRejectStageID != "implement" || copied.CreatedAt == "" {
		t.Fatalf("copy = %+v", copied)
	}
	for _, method := range []string{"PATCH", "DELETE"} {
		f.refused(method, "/workflows/wf_builtin_strict", `{"name":"Mine"}`, http.StatusConflict, "workflow_builtin")
		f.refused(method, "/workflows/wf_gone", `{"name":"Mine"}`, http.StatusNotFound, "not_found")
	}
	f.refused("POST", "/workflows", `{"clone_of":"wf_gone"}`, http.StatusBadRequest, "invalid_request")
	f.refused("PATCH", "/workflows/"+made.ID, `{"clone_of":"wf_builtin_quick"}`, http.StatusBadRequest, "invalid_request")

	changed := f.write("PATCH", "/workflows/"+made.ID, `{"max_rework_rounds":0,"require_owner_acceptance":false,"stages":[
		{"name":"Build","kind":"implement","role":"@dev","contract":{"commit":true}},
		{"id":"look","name":"Look","kind":"review","role":"@review","readonly":true,"contract":{"verdict":true},"on_reject_stage_id":"stage-1"}]}`).State
	got, _ := changed.findWorkflow(made.ID)
	if got.Name != "Ours" || got.MaxReworkRounds != 0 || got.RequireOwnerAcceptance || got.Stages[0].ID != "stage-1" || got.Stages[1].OnRejectStageID != "stage-1" {
		t.Fatalf("changed = %+v", got)
	}

	projects := &client{t: t, h: f.s}
	project := projects.ok("POST", "", fmt.Sprintf(`{"name":"P","default_workflow_id":%q}`, made.ID)).ID
	projects.refused("PATCH", "/"+project, `{"default_workflow_id":"wf_gone"}`, http.StatusBadRequest, "invalid_request")
	if after := f.write("DELETE", "/workflows/"+made.ID, "").State; len(after.Workflows) != 0 || after.Projects[0].DefaultWorkflowID != "" {
		t.Errorf("after the delete = %+v", after)
	}
	projects.ok("PATCH", "/"+project, `{"default_workflow_id":"wf_builtin_quick"}`)
	if st, err := f.s.view(); err != nil || st.Projects[0].DefaultWorkflowID != "wf_builtin_quick" {
		t.Errorf("a built-in default = %+v, %v", st.Projects, err)
	}
}

func TestAWorkflowThatCannotRunIsRefused(t *testing.T) {
	const build, check = `{"id":"b","name":"Build","kind":"implement","role":"@dev","contract":{"commit":true}}`,
		`{"id":"c","name":"Check","kind":"review","role":"@review","readonly":true,"contract":{"verdict":true,"commit":true}}`
	f := newFlowHub(t)
	many := strings.TrimSuffix(strings.Repeat(`{"name":"Build","kind":"implement","role":"@dev","contract":{"commit":true}},`, 7), ",")
	for name, stages := range map[string]string{
		"no stages":                  ``,
		"too many":                   many,
		"no name":                    strings.Replace(build, `"Build"`, `" "`, 1),
		"an unknown kind":            strings.Replace(build, "implement", "guess", 1),
		"no role":                    strings.Replace(build, "@dev", "", 1),
		"a model for a role":         strings.Replace(build, "@dev", "gpt 9", 1),
		"the same id twice":          build + "," + build,
		"a read-only implementer":    strings.Replace(build, `"contract"`, `"readonly":true,"contract"`, 1),
		"a writing reviewer":         build + "," + strings.Replace(check, `"readonly":true,`, "", 1),
		"a review without a verdict": build + "," + strings.Replace(check, `"verdict":true,`, "", 1),
		"nothing handed on":          strings.Replace(build, `"commit":true`, "", 1),
		"a first stage that judges":  strings.Replace(check, `,"commit":true`, "", 1),
		"a read-only commit":         `{"name":"Look","kind":"custom","role":"@dev","readonly":true,"contract":{"commit":true}}`,
		"a commit nobody made":       `{"name":"Look","kind":"investigate","role":"@dev","contract":{"artifact":true}},` + check,
		"back to a later stage":      build + "," + strings.Replace(check, `"id":"c"`, `"id":"c","on_reject_stage_id":"c"`, 1),
		"long instructions":          strings.Replace(build, `"id":"b"`, `"prompt":"`+strings.Repeat("a", maxPrompt+1)+`"`, 1),
	} {
		if status, code := f.call("POST", "/workflows", `{"name":"W","stages":[`+stages+`]}`, nil); status != http.StatusBadRequest || code != "invalid_request" {
			t.Errorf("%s = %d %s", name, status, code)
		}
	}
	for _, body := range []string{`{"name":"","stages":[` + build + `]}`, `{"stages":[` + build + `]}`, `{"name":"W"}`, `{"name":"W","max_rework_rounds":11,"stages":[` + build + `]}`, `{"nome":"W"}`} {
		f.refused("POST", "/workflows", body, http.StatusBadRequest, "invalid_request")
	}
	if st, err := f.s.view(); err != nil || len(st.Workflows) != 0 {
		t.Errorf("a refused workflow was kept: %+v, %v", st.Workflows, err)
	}
	f.write("POST", "/workflows", `{"name":"W","stages":[`+build+","+check+`]}`)
}

// The whole way of the standard workflow: built, sent back once, passed, and left for the owner.
func TestATaskRunsItsWorkflowToTheOwnersAcceptance(t *testing.T) {
	f := newFlowHub(t)
	before := f.read()
	before.must(t, "not_started:")
	if before.Available == nil || len(before.Available.Workflows) != 3 || !slices.Equal(before.Actions, []string{"start"}) || before.Stages == nil {
		t.Fatalf("before = %+v", before)
	}

	got := f.startOn(`{"workflow_id":"wf_builtin_standard","machine_id":"m1","path":"/src/app/"}`)
	got.must(t, "waiting_agent: pending pending | pending")
	if len(f.posted) != 1 || f.posted[0].Title != "Ship it" || *f.posted[0].MaxReworkRounds != 2 || len(f.posted[0].Stages) != 2 {
		t.Fatalf("posted = %+v", f.posted)
	}
	build, review := f.posted[0].Stages[0], f.posted[0].Stages[1]
	if build.Kind != "implement" || build.Role != "@dev" || build.ReadOnly || !build.Contract.Commit || build.Prompt == "" || build.Model != "" ||
		review.Kind != "review" || review.Role != "@review" || !review.ReadOnly || !review.Contract.Verdict {
		t.Errorf("stages = %+v", f.posted[0].Stages)
	}
	if len(f.sessions) != 1 || f.sessions[0]["machine_id"] != "m1" || f.sessions[0]["cwd"] != "/src/app" || f.sessions[0]["todo_id"] != "t1" ||
		f.sessions[0]["launcher"] != "claude-a" || f.sessions[0]["prompt"] != nil {
		t.Errorf("sessions = %v", f.sessions)
	}
	if len(f.decisions) != 1 || f.decisions[0]["choice"] != builtin.acceptance.Owner {
		t.Errorf("decisions = %v", f.decisions)
	}
	if last := f.asked; slices.Index(last, "/api/v1/sessions") < slices.Index(last, "/api/v1/todos/t1/pipeline") {
		t.Errorf("the Agent came before the pipeline: %v", last)
	}
	for _, r := range f.seen {
		op := r.Header.Get("X-Persona-Op-Id")
		if r.Context().Value(callerKey{}) != "owner" || op == "op1" || (op != "") != (r.URL.Path == "/api/v1/sessions") {
			t.Errorf("%s was not asked as the caller, or under operation %q", r.URL.Path, op)
		}
	}
	if st, _ := f.s.view(); st.TaskMeta["t1"].WorkflowID != "wf_builtin_standard" {
		t.Errorf("meta = %+v", st.TaskMeta["t1"])
	}

	f.agents, f.phase = `{"machine_id":"m1","session_id":"s1"}`, "working"
	f.takes("s1")
	got = f.read()
	got.must(t, "running: running pending | pending")
	if got.Workflow == nil || got.Workflow.ID != "wf_builtin_standard" || !got.Workflow.Builtin || got.Stages[0].Name != "Implement" || got.Available != nil ||
		got.Stages[0].Session == nil || got.Stages[0].Session.SessionID != "s1" || !slices.Equal(got.Actions, []string{"cancel"}) ||
		got.Next == nil || *got.Next != (nextStep{To: "stage", Stage: "review"}) {
		t.Errorf("first stage = %+v", got)
	}
	f.refused("POST", "/tasks/t1/workflow/start", `{"workflow_id":"wf_builtin_quick"}`, http.StatusConflict, "workflow_running")

	f.report(assistantwire.RolePipelineReceipt{Head: testHead, Summary: "Built"})
	f.takes("s2")
	got = f.read()
	got.must(t, "running: passed running | pending")
	if got.Stages[0].Head != testHead || got.Next == nil || *got.Next != (nextStep{To: "owner", RejectTo: "stage", RejectStage: "implement"}) {
		t.Errorf("in review = %+v", got)
	}

	f.report(assistantwire.RolePipelineReceipt{Head: testHead, Verdict: "changes", Findings: []string{"The empty list crashes"}})
	got = f.read()
	got.must(t, "running: running rejected | pending")
	if len(got.Recover) != 0 || got.Rounds != 1 || got.Stages[0].Reworks != 1 || got.Stages[1].Rejections != 1 || !slices.Equal(got.Stages[1].Findings, []string{"The empty list crashes"}) {
		t.Errorf("sent back = %+v", got)
	}

	f.report(assistantwire.RolePipelineReceipt{Head: strings.Repeat("b", 40), Summary: "Fixed"})
	f.report(assistantwire.RolePipelineReceipt{Head: strings.Repeat("b", 40), Verdict: "pass", Summary: "Good"})
	f.phase, f.more = "pending_review", `,"supervisor":"c1"`
	got = f.read()
	got.must(t, "waiting_owner: passed passed | waiting_owner")
	if !got.Gate.Checking || got.Next == nil || got.Next.To != "finish" || slices.Contains(got.Actions, "resume") {
		t.Errorf("at the gate = %+v", got)
	}
	f.more = `,"supervisor":"c1","supervision":{"state":"user_check"}`
	if got = f.read(); got.State != "waiting_owner" || got.Gate.Checking {
		t.Errorf("checked by the supervisor = %+v", got.Gate)
	}

	f.phase, f.more = "done", ""
	f.pipeline.State = assistantwire.RolePipelineCompleted
	got = f.read()
	got.must(t, "completed: passed passed | passed")
	if len(got.Actions) != 0 || got.Available != nil || got.Next != nil {
		t.Errorf("done = %+v", got)
	}
	f.refused("POST", "/tasks/t1/workflow/start", `{"workflow_id":"wf_builtin_quick"}`, http.StatusConflict, "todo_not_open")
}

func TestAWorkflowOutOfRoundsStopsForTheOwner(t *testing.T) {
	f := newFlowHub(t)
	f.agents = `{"machine_id":"m1","session_id":"s1"}`
	f.startOn(`{"workflow_id":"wf_builtin_quick"}`).must(t, "running: running pending")
	if len(f.sessions) != 0 || len(f.decisions) != 0 {
		t.Errorf("sessions %v, decisions %v", f.sessions, f.decisions)
	}
	for range 2 {
		f.report(assistantwire.RolePipelineReceipt{Head: testHead})
		if v := f.read(); v.Rounds == v.MaxRounds && v.Next.RejectTo != "owner" {
			t.Errorf("next = %+v", v.Next)
		}
		f.report(assistantwire.RolePipelineReceipt{Head: testHead, Verdict: "changes", Findings: []string{"No"}})
	}
	got := f.read()
	got.must(t, "blocked: passed waiting_owner")
	if got.Reason != "rounds_used_up" || !slices.Equal(got.Actions, []string{"resume", "cancel"}) {
		t.Errorf("out of rounds = %+v", got)
	}

	f.pipeline.State, f.pipeline.ClosedAt = assistantwire.RolePipelineCancelled, f.now
	got = f.read()
	got.must(t, "cancelled: passed cancelled")
	if got.Available == nil || !slices.Equal(got.Actions, []string{"start"}) {
		t.Errorf("cancelled = %+v", got)
	}
	f.startOn(`{"workflow_id":"wf_builtin_standard"}`).must(t, "running: running pending | pending")
	if len(f.decisions) != 1 {
		t.Fatalf("decisions = %v", f.decisions)
	}
	// Back on a workflow the supervisor may close: its answer takes the earlier one's place.
	f.pipeline.State = assistantwire.RolePipelineCancelled
	f.startOn(`{"workflow_id":"wf_builtin_quick"}`).must(t, "running: running pending")
	if len(f.decisions) != 2 || f.decisions[1]["supersedes_id"] != "dec_0" || f.decisions[1]["choice"] != builtin.acceptance.Supervisor {
		t.Errorf("decisions = %v", f.decisions)
	}
}

func TestAPipelineFromElsewhereIsShownWithoutAWorkflow(t *testing.T) {
	f := newFlowHub(t)
	f.agents = `{"machine_id":"m1","session_id":"s1"}`
	f.startOn(`{"workflow_id":"wf_builtin_standard"}`)
	f.pipeline.CreatedAt = f.pipeline.CreatedAt.Add(time.Hour)
	got := f.read()
	got.must(t, "running: running pending")
	if got.Workflow != nil || got.Stages[0].Name != "" {
		t.Errorf("run = %+v", got)
	}
}

func TestAStartUsesTheDefaultOfTheTasksProject(t *testing.T) {
	f := newFlowHub(t)
	projects := &client{t: t, h: f.s}
	f.refused("POST", "/tasks/t1/workflow/start", `{}`, http.StatusBadRequest, "no_default_workflow")
	projects.ok("POST", "", `{"name":"By direction","direction_id":"c9","default_workflow_id":"wf_builtin_strict"}`)
	root := projects.ok("POST", "", `{"name":"By parent","root_todo_ids":["t0"],"default_workflow_id":"wf_builtin_quick"}`).ID
	f.on("/api/v1/tasks/t0", `{"task":{"id":"t0","phase":"idle","part_of":"t1"}}`)
	f.more = `,"effective_direction_id":"c9"`
	started := func(want string) {
		t.Helper()
		f.pipeline = nil
		if got := f.startOn(`{}`); got.Workflow == nil || got.Workflow.ID != want {
			t.Errorf("started on %+v, want %s", got.Workflow, want)
		}
	}
	started("wf_builtin_strict")
	f.more = `,"effective_direction_id":"c9","part_of":"t0"`
	started("wf_builtin_quick")
	projects.ok("PATCH", "/"+root, `{"default_workflow_id":""}`)
	f.pipeline = nil
	f.refused("POST", "/tasks/t1/workflow/start", `{}`, http.StatusBadRequest, "no_default_workflow")
}

func TestAStartThatCannotBeMadeChangesNothing(t *testing.T) {
	f := newFlowHub(t)
	const path = "/tasks/t1/workflow/start"
	f.refused("POST", path, `{"workflow_id":"wf_gone"}`, http.StatusNotFound, "workflow_not_found")
	f.refused("POST", path, `{"workflow_id":"wf_builtin_quick","machine_id":"m1"}`, http.StatusBadRequest, "invalid_request")
	f.refused("POST", path, `{"workflow_id":"wf_builtin_quick","machine_id":"m1","path":"src"}`, http.StatusBadRequest, "invalid_request")
	f.refused("POST", path, `{"flow":1}`, http.StatusBadRequest, "invalid_request")
	f.refused("POST", "/tasks/none/workflow/start", `{"workflow_id":"wf_builtin_quick"}`, http.StatusNotFound, "not_found")
	f.on("/api/v1/assistant/collaboration-roles", `{"roles":[]}`)
	f.refused("POST", path, `{"workflow_id":"wf_builtin_quick"}`, http.StatusConflict, "collaboration_roles_off")
	f.on("/api/v1/assistant/collaboration-roles", `{"roles":[{"role":"@review","kind":"review","readonly":true}]}`)
	f.refused("POST", path, `{"workflow_id":"wf_builtin_quick"}`, http.StatusConflict, "no_role")
	f.on("/api/v1/assistant/collaboration-roles", testRoles)
	f.agents = `{"machine_id":"m1","session_id":"s1"}`
	f.refused("POST", path, `{"workflow_id":"wf_builtin_quick","machine_id":"m1","path":"/src"}`, http.StatusConflict, "task_has_agent")
	f.refuse("/api/v1/tasks/t1/decisions", http.StatusServiceUnavailable, `{"code":"assistant_offline"}`)
	f.refused("POST", path, `{"workflow_id":"wf_builtin_standard"}`, http.StatusServiceUnavailable, "assistant_offline")
	if st, _ := f.s.view(); len(f.posted) != 0 || len(f.sessions) != 0 || len(st.TaskMeta) != 0 {
		t.Errorf("posted %v, sessions %v, meta %v", f.posted, f.sessions, st.TaskMeta)
	}
}

func TestAnAgentThatDoesNotStartLeavesThePipelineWaiting(t *testing.T) {
	f := newFlowHub(t)
	f.refuse("/api/v1/sessions", http.StatusServiceUnavailable, `{"code":"machine_offline"}`)
	const body = `{"workflow_id":"wf_builtin_quick","machine_id":"m1","path":"/src"}`
	got := f.startOn(body)
	got.must(t, "waiting_agent: pending pending")
	if got.AgentError != whyOffline || !slices.Equal(got.Actions, []string{"start", "cancel"}) || got.Available == nil {
		t.Errorf("without an Agent = %+v", got)
	}
	f.startOn(body)
	if len(f.posted) != 2 {
		t.Errorf("a waiting pipeline was not started again: %d", len(f.posted))
	}
}

func TestATasksWorkflowAnswersWhateverTheManagerSays(t *testing.T) {
	const task, pipeline, roles = "/api/v1/tasks/t1", "/api/v1/todos/t1/pipeline", "/api/v1/assistant/collaboration-roles"
	for name, tc := range map[string]struct {
		path   string
		status int
		body   string
		state  string
		reason string
	}{
		"switched off":     {pipeline, http.StatusConflict, `{"code":"collaboration_roles_off"}`, runUnavailable, whyOff},
		"no such route":    {pipeline, http.StatusNotFound, `404 page not found`, runUnavailable, whyOutdated},
		"manager gone":     {pipeline, http.StatusServiceUnavailable, `{"code":"assistant_offline"}`, runUnavailable, whyOffline},
		"broken":           {pipeline, http.StatusInternalServerError, `oops`, runUnavailable, whyUnavailable},
		"not JSON":         {pipeline, http.StatusOK, `<html>`, runUnavailable, whyUnavailable},
		"a missing stage":  {pipeline, http.StatusOK, `{"pipeline":{"state":"running","current":3,"stages":[]}}`, runUnavailable, whyUnavailable},
		"an empty answer":  {pipeline, http.StatusOK, `{}`, runNotStarted, ""},
		"no such task":     {task, http.StatusNotFound, `{"code":"task_not_found"}`, runUnavailable, whyGone},
		"task unavailable": {task, http.StatusBadGateway, `{}`, runUnavailable, whyUnavailable},
		"no roles":         {roles, http.StatusServiceUnavailable, `{"code":"assistant_offline"}`, runNotStarted, ""},
	} {
		f := newFlowHub(t)
		f.refuse(tc.path, tc.status, tc.body)
		got := f.read()
		if got.State != tc.state || got.Reason != tc.reason || got.Stages == nil || got.Actions == nil || got.Recover == nil {
			t.Errorf("%s = %+v", name, got)
		}
		if tc.path == roles && (got.Available == nil || got.Available.RolesMissing != whyOffline || len(got.Actions) != 0) {
			t.Errorf("%s = %+v", name, got)
		}
	}
}

func TestStoppedStagesAreTheOwnersOnlyWhenThePipelineSaysSo(t *testing.T) {
	f := newFlowHub(t)
	f.agents = `{"machine_id":"m1","session_id":"s1"}`
	f.startOn(`{"workflow_id":"wf_builtin_standard"}`)
	f.takes("s1")
	yes, no := true, false
	for _, tc := range []struct {
		effective assistantwire.RolePipelineEffectiveState
		owner     *bool
		want      string
		reason    string
	}{
		{"receipt_missing", &no, "running: running pending | pending", "receipt_missing"},
		{"receipt_missing", &yes, "blocked: waiting_owner pending | pending", "receipt_missing"},
		{"failed", nil, "blocked: waiting_owner pending | pending", "failed"},
		{"task_waiting", &no, "paused: running pending | pending", "task_waiting"},
	} {
		sum := rolepipeline.SummaryOf(f.pipeline)
		sum.EffectiveState, sum.OwnerActionRequired = tc.effective, tc.owner
		sum.SuggestedActions = []assistantwire.RolePipelineRecoveryKind{"retry_stage", "skip_review", "later"}
		body, _ := json.Marshal(assistantwire.RolePipelineResponse{Pipeline: f.pipeline, Summary: sum})
		f.on("/api/v1/todos/t1/pipeline", string(body))
		got := f.read()
		got.must(t, tc.want)
		if got.Reason != tc.reason || !slices.Equal(got.Recover, []assistantwire.RolePipelineRecoveryKind{"retry_stage"}) {
			t.Errorf("%s: reason %q, recover %v", tc.effective, got.Reason, got.Recover)
		}
	}
}

// Every state here is the pipeline's own judgement of the facts, so what the run says is held to the task's card.
func TestTheRunSaysWhatTheTaskWaitsFor(t *testing.T) {
	const reviewing = "running: passed running | pending"
	begin := func(t *testing.T) *flowHub {
		f := newFlowHub(t)
		f.agents = `{"machine_id":"m1","session_id":"s1"}`
		f.startOn(`{"workflow_id":"wf_builtin_standard"}`)
		f.takes("s1")
		f.report(assistantwire.RolePipelineReceipt{Head: testHead})
		f.takes("s2")
		f.read().must(t, reviewing)
		return f
	}
	passed := func(t *testing.T) *flowHub {
		f := begin(t)
		f.report(assistantwire.RolePipelineReceipt{Head: testHead, Verdict: "pass"})
		return f
	}
	expect := func(got workflowRunView, want, reason string, actions ...string) {
		t.Helper()
		got.must(t, want)
		if got.Reason != reason || !slices.Equal(got.Actions, append([]string{}, actions...)) {
			t.Errorf("%s: reason %q, actions %v", want, got.Reason, got.Actions)
		}
	}

	f := passed(t)
	expect(f.read(), "waiting_owner: passed passed | waiting_owner", "")
	f.more = `,"supervisor":"c1","supervision":{"state":"needs_user"}`
	f.facts = rolepipeline.TaskFacts{DecisionOpen: true}
	expect(f.read(), "blocked: passed passed | pending", "question")

	f = begin(t)
	expect(f.read(), reviewing, "", "cancel")
	f.facts = rolepipeline.TaskFacts{DecisionOpen: true}
	expect(f.read(), "blocked: passed waiting_owner | pending", "question", "cancel")

	// The supervisor asks for the owner's look before the review is over.
	f.facts, f.more = rolepipeline.TaskFacts{UserCheck: true}, `,"supervisor":"c1","supervision":{"state":"user_check"}`
	got := f.read()
	expect(got, "waiting_owner: passed running | waiting_owner", "early_check", "cancel")
	if !got.Stages[1].Current || got.Gate.Checking {
		t.Errorf("an early check = %+v", got)
	}
	f.report(assistantwire.RolePipelineReceipt{Head: testHead, Verdict: "pass"})
	expect(f.read(), "waiting_owner: passed passed | waiting_owner", "")

	f = begin(t)
	f.pipeline.HandedOffToSupervisor = true
	expect(f.read(), "blocked: passed waiting_owner | pending", "stage_blocked", "cancel")
	f.pipeline.Supervisor, f.pipeline.HandoffNotifiedAt = "c1", f.now
	expect(f.read(), "paused: passed running | pending", "supervisor", "cancel")
	f.facts = rolepipeline.TaskFacts{DecisionOpen: true}
	expect(f.read(), "blocked: passed waiting_owner | pending", "question", "cancel")
}

func TestAPersonalStageIsHandedOutOnlyWhileItWaits(t *testing.T) {
	f := newFlowHub(t)
	f.agents = `{"machine_id":"m1","session_id":"s1"}`
	f.startOn(`{"workflow_id":"wf_builtin_standard"}`)
	f.pipeline.Stages[0].PersonalAgent = &assistantwire.RolePersonalAgent{}
	for name, tc := range map[string]struct {
		turn *assistantwire.RolePersonalTurn
		want []string
	}{
		"nobody was asked": {nil, []string{"cancel"}},
		"waiting":          {&assistantwire.RolePersonalTurn{Waiting: true}, []string{"dispatch", "cancel"}},
		"under way":        {&assistantwire.RolePersonalTurn{ID: "turn"}, []string{"cancel"}},
	} {
		f.pipeline.PersonalTurn = tc.turn
		if got := f.read(); !slices.Equal(got.Actions, tc.want) {
			t.Errorf("%s: actions %v, want %v", name, got.Actions, tc.want)
		}
	}
}

func TestResumeIsOfferedOnlyWhereTheStageCanBeRetried(t *testing.T) {
	f := newFlowHub(t)
	f.agents = `{"machine_id":"m1","session_id":"s1"}`
	f.startOn(`{"workflow_id":"wf_builtin_standard"}`)
	f.takes("s1")
	f.pipeline.State = assistantwire.RolePipelineNeedsUser
	for _, kinds := range [][]assistantwire.RolePipelineRecoveryKind{{"retry_stage", "archive"}, {"archive"}} {
		sum := rolepipeline.SummaryOf(f.pipeline)
		sum.SuggestedActions = kinds
		body, _ := json.Marshal(assistantwire.RolePipelineResponse{Pipeline: f.pipeline, Summary: sum})
		f.on("/api/v1/todos/t1/pipeline", string(body))
		if got := f.read(); slices.Contains(got.Actions, "resume") != (len(kinds) == 2) {
			t.Errorf("%v: actions %v", kinds, got.Actions)
		}
	}
}

func TestOnlyTheOwnersOwnCloseIsAnAcceptance(t *testing.T) {
	const asked, plain = `{"verdict":"accepted","user_check":true}`, `{"verdict":"accepted"}`
	for name, tc := range map[string]struct {
		by, reviews string
		want        acceptanceRun
	}{
		"ticked by the owner":           {"", "", acceptanceRun{State: stagePassed}},
		"passed by the owner":           {"review", asked, acceptanceRun{State: stagePassed}},
		"closed by the supervisor":      {"review", plain, acceptanceRun{State: gateClosed, BySupervisor: true}},
		"closed after asking the owner": {"review", asked + "," + plain, acceptanceRun{State: gateClosed, BySupervisor: true}},
		"closed by the hub":             {"auto", asked, acceptanceRun{State: gateClosed}},
		"closed by a report":            {"reported", "", acceptanceRun{State: gateClosed}},
	} {
		f := newFlowHub(t)
		f.agents = `{"machine_id":"m1","session_id":"s1"}`
		f.startOn(`{"workflow_id":"wf_builtin_standard"}`)
		f.phase, f.pipeline.State = "done", assistantwire.RolePipelineCompleted
		f.more = fmt.Sprintf(`,"done_by":%q,"supervision":{"state":"accepted","reviews":[%s]}`, tc.by, tc.reviews)
		if got := f.read(); got.State != runCompleted || *got.Gate != tc.want {
			t.Errorf("%s: gate = %+v, want %+v", name, *got.Gate, tc.want)
		}
	}
}
