//go:build !assistant_shard || assistant_task

package assistant

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"github.com/nwverse/persona/server/internal/assistantwire"
	"github.com/nwverse/persona/server/internal/db"
	"github.com/nwverse/persona/server/internal/proto"
)

// personalTurnStore also lists the stored live turns, as the database does.
type personalTurnStore struct{ *pipelinePlanStore }

func (st personalTurnStore) PersonalRolePipelineIDs(context.Context) ([]string, error) {
	st.rp.mu.Lock()
	defer st.rp.mu.Unlock()
	var ids []string
	for id, raw := range st.rp.rows {
		var p assistantwire.RolePipeline
		if err := json.Unmarshal(raw, &p); err != nil {
			return nil, err
		}
		if p.PersonalTurn != nil && p.PersonalTurn.ID != "" {
			ids = append(ids, id)
		}
	}
	return ids, nil
}

// A personal Agent at work on a stage is on no to-do row: its pipeline alone says the conversation is in progress.
func TestConversationWorkFollowsAPersonalTurn(t *testing.T) {
	st := personalTurnStore{&pipelinePlanStore{profileTaskStore: &profileTaskStore{memStore: &memStore{}, plans: map[string]db.TaskPlanRow{}}, rp: newPipelineTestStore()}}
	s, _ := restartHubWithStore(t, st)
	enablePipeline(t, s, nil)
	e := &clubExtension{catalog: stageCatalog}
	s.SetExtensions(e)
	ctx := t.Context()
	want := func(s *Service, step string, phase proto.WorkPhase) {
		t.Helper()
		work, row := leadShown(s, "conv1")
		if work.Phase != phase || row.BackgroundWorking != (phase == proto.WorkWorking) {
			t.Fatalf("%s: phase %q, background %v, want %q", step, work.Phase, row.BackgroundWorking, phase)
		}
	}
	plan := &TaskPlan{ID: "plan_personal", Conversation: "conv1", State: planOpen, Tasks: []PlanTask{{
		Title: "Inspect redirects", Prompt: "Inspect redirects", Machine: "box", Cwd: "/Users/me/code/app",
		RolePipeline: &assistantwire.RolePipelinePlanSpec{Enabled: true, Stages: []assistantwire.RolePipelineStage{
			{Role: "@codeinsight", Prompt: "find", PersonalAgent: &assistantwire.RolePersonalAgent{AccountID: "b", SessionKey: "check"}},
			{Role: "@summarizer", Prompt: "summarize", PersonalAgent: &assistantwire.RolePersonalAgent{AccountID: "a"}},
		}},
	}}}
	mustDo(t, s.savePlan(ctx, plan))
	started, err := s.startPlan(ctx, plan.ID, nil, false)
	mustDo(t, err)
	id := started.Tasks[0].TodoID
	turn := waitPersonalTurn(t, s, id).PersonalTurn.ID
	waitForCondition(t, 3*time.Second, "start released", func() bool { return !s.tasks.starts.InFlight(id) })
	todo := todoNow(s, id)
	if len(todo.Agents) != 0 || !todo.AtRest() {
		t.Fatalf("the to-do itself shows the work: %+v", todo)
	}
	want(s, "at work", proto.WorkWorking)

	next := func() *Service {
		s := newFleetTestOn(t, st).s
		enablePipeline(t, s, nil)
		s.SetExtensions(e)
		putTodo(s, todo)
		s.todos.bumpGen()
		want(s, "restarted, pipelines not read yet", "")
		return s
	}
	loaded := next()
	loaded.rearmRolePipelineTimeouts(ctx)
	want(loaded, "restored at startup", proto.WorkWorking)
	polled := next()
	polled.pollPersonalStages(ctx)
	want(polled, "restored by the poll", proto.WorkWorking)
	if polled.originWorkChanged() {
		t.Fatal("the restored work was not published")
	}

	e.setRead(map[string]any{"session_key": "check", "state": "waiting"})
	s.pollPersonalStages(ctx)
	if !mustRolePipeline(t, s, id).PersonalTurn.Waiting {
		t.Fatal("the turn is not waiting")
	}
	want(s, "waiting for an answer", proto.WorkWorking)

	off, on := false, true
	setSettings(t, s, func(v *Settings) { v.Features.Try("collaboration_roles", &off) })
	s.pollPersonalStages(ctx)
	want(s, "no longer followed", "")
	setSettings(t, s, func(v *Settings) { v.Features.Try("collaboration_roles", &on) })
	s.pollPersonalStages(ctx)
	want(s, "followed again", proto.WorkWorking)

	e.setRead(map[string]any{"session_key": "check", "state": "idle", "messages": []any{map[string]string{
		"role": "assistant", "text": fmt.Sprintf(`{"turn":"%s","kind":"done","artifact_ref":"findings.md","summary":"missing check"}`, turn),
	}}})
	s.pollPersonalStages(ctx)
	p := mustRolePipeline(t, s, id)
	if p.Current != 1 || p.PersonalTurn == nil || p.PersonalTurn.ID != "" {
		t.Fatalf("the next stage does not wait for the owner to send it: %+v", p)
	}
	want(s, "ended, the next stage not sent", "")
}
