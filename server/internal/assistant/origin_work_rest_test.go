package assistant

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"github.com/nwverse/persona/server/internal/assistant/fleetinventory"
	todobook "github.com/nwverse/persona/server/internal/assistant/task/book"
	"github.com/nwverse/persona/server/internal/assistant/task/taskapp"
	"github.com/nwverse/persona/server/internal/assistantwire"
	"github.com/nwverse/persona/server/internal/db"
	"github.com/nwverse/persona/server/internal/proto"
)

// lostEditStore runs a plan edit and then fails to commit it.
type lostEditStore struct{ *profileTaskStore }

func (st lostEditStore) EditStartedPlanTask(ctx context.Context, id string, index int, edit func(json.RawMessage) (json.RawMessage, error)) (*db.TaskPlanRow, bool, error) {
	row, err := st.TaskPlan(ctx, id)
	if err != nil {
		return nil, false, err
	}
	var tasks []json.RawMessage
	if err := json.Unmarshal(row.Tasks, &tasks); err != nil {
		return nil, false, err
	}
	if _, err := edit(tasks[index]); err != nil {
		return nil, false, err
	}
	return nil, false, errors.New("commit lost")
}

// leadShown is conversation lead's work of its to-dos and the row clients get of it while its own turn is over.
func leadShown(s *Service, lead string) (proto.WorkState, proto.Session) {
	work := s.todos.originWork(time.Now(), s.briefingHolds)
	rows := []proto.Session{{Assistant: true, SessionID: lead, Status: proto.StatusDone, State: proto.StateIdle}}
	fleetinventory.ProjectSupervision(rows, work, nil)
	return work[lead], rows[0]
}

// An idle conversation is in progress for the to-dos somebody or something moves, not for one nobody has started.
func TestConversationWorkOfEachTodoState(t *testing.T) {
	now := time.Now()
	agents := []TodoAgent{{MachineID: "m1", SessionID: "worker"}}
	reviewed := func(state, verdict string, parkEnded time.Time) *Supervision {
		return &Supervision{Supervisor: "lead", State: state, Reviews: []TaskReview{{At: now, Verdict: verdict, ParkEndedAt: parkEnded}}}
	}
	fresh := &Supervision{Supervisor: "lead"}
	external := &assistantwire.TaskWaitState{WaitingOn: assistantwire.WaitExternal}
	for _, tc := range []struct {
		name    string
		todo    Todo
		phase   proto.WorkPhase
		running int
	}{
		{"never started", Todo{Supervision: fresh}, "", 0},
		{"park ended", Todo{Supervision: reviewed("", todobook.ReviewParked, now)}, "", 0},
		{"park ended, phase left working", Todo{Supervision: reviewed("", todobook.ReviewParked, now), Phase: assistantwire.TaskPhaseWorking}, "", 0},
		{"agent without a report yet", Todo{Supervision: fresh, Agents: agents}, proto.WorkWorking, 1},
		{"agent working", Todo{Supervision: fresh, Agents: agents, Phase: assistantwire.TaskPhaseWorking}, proto.WorkWorking, 1},
		{"preparing", Todo{Supervision: fresh, Phase: assistantwire.TaskPhasePreparing}, proto.WorkWorking, 1},
		{"pending review", Todo{Supervision: reviewed(todobook.ReviewPending, "", time.Time{}), Phase: assistantwire.TaskPhaseDone}, proto.WorkWorking, 1},
		{"failed start", Todo{Supervision: fresh, StartError: "failed", DoneAt: &now}, proto.WorkBlocked, 0},
		{"waiting externally", Todo{Supervision: fresh, Phase: assistantwire.TaskPhaseWaiting, WaitState: external}, proto.WorkBlocked, 0},
		{"parked", Todo{Supervision: reviewed(todobook.ReviewParked, todobook.ReviewParked, time.Time{})}, proto.WorkBlocked, 0},
		{"needs the owner", Todo{Supervision: reviewed(todobook.ReviewNeedsUser, todobook.ReviewNeedsUser, time.Time{})}, proto.WorkBlocked, 0},
		{"owner checks", Todo{Supervision: reviewed(todobook.ReviewUserCheck, todobook.ReviewAccepted, time.Time{})}, proto.WorkBlocked, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, _ := newQuietService(t)
			tc.todo.ID, tc.todo.Origin = "todo_x", "lead"
			putTodo(s, tc.todo)
			work, row := leadShown(s, "lead")
			moving := tc.phase != ""
			if work.Phase != tc.phase || work.Running != tc.running || s.todos.supervises("lead", s.briefingHolds) != moving {
				t.Fatalf("work = %+v, want phase %q with %d running", work, tc.phase, tc.running)
			}
			if row.BackgroundWorking != moving || row.BackgroundWaiting != (tc.phase == proto.WorkBlocked) || (row.State == proto.StateWorking) != moving {
				t.Fatalf("row state %s, background %v, waiting %v", row.State, row.BackgroundWorking, row.BackgroundWaiting)
			}
		})
	}
}

// A start on its way is in no to-do row. The counted work follows it although the book itself did not change.
func TestConversationWorkFollowsAStartOnItsWay(t *testing.T) {
	s, _ := newQuietService(t)
	putTodo(s, Todo{ID: "todo_x", Origin: "lead", Supervision: &Supervision{Supervisor: "lead"}})
	s.todos.bumpGen()
	want := func(step string, phase proto.WorkPhase) {
		t.Helper()
		if work, _ := leadShown(s, "lead"); work.Phase != phase {
			t.Fatalf("%s: phase %q, want %q", step, work.Phase, phase)
		}
	}
	want("never started", "")
	starts := &s.tasks.starts
	claim := starts.TrackPlan("todo_x", taskapp.StartClaim{}, false, false)
	want("start in flight", proto.WorkWorking)
	starts.NoteQueued("todo_x", true)
	starts.Finish(claim, proto.Session{}, false)
	want("start in line", proto.WorkWorking)
	starts.NoteQueued("todo_x", false)
	want("start dropped", "")
}

// A dispatched task the admission gate holds back stays in progress, also for a manager that starts with it in line.
func TestConversationWorkKeepsAQueuedStart(t *testing.T) {
	s, _, d := supervisedQueueHub(t)
	stopSupervisionTimers(s)
	busyOverloaded(d)
	p, todo := queuedStart(t, s, "busy")
	if p.Tasks[0].Queue == nil || len(todo.Agents) != 0 {
		t.Fatalf("the start is not in line: %+v", p.Tasks[0])
	}
	want := func(step string, phase proto.WorkPhase) {
		t.Helper()
		if work, _ := leadShown(s, "conv1"); work.Phase != phase {
			t.Fatalf("%s: phase %q, want %q", step, work.Phase, phase)
		}
	}
	want("held back", proto.WorkWorking)
	s.tasks.starts.SyncQueued(nil, time.Now().Add(time.Hour)) // what a new process knows
	want("not read yet", "")
	s.sweepAdmissionQueue(context.Background())
	want("read from the plans", proto.WorkWorking)
	mustDo(t, s.patchPlanTask(context.Background(), p.ID, 0, func(pt *PlanTask) { pt.Queue = nil }))
	want("taken out of the line", "")
}

// A start that ends without touching its to-do leaves no conversation shown in progress.
func TestAStartThatEndsEarlyPublishesTheConversationWork(t *testing.T) {
	s := newFleetTest(t).s
	putTodo(s, Todo{ID: "todo_x", Origin: "lead", Supervision: &Supervision{Supervisor: "lead"}})
	s.todos.bumpGen()
	shown := func() proto.WorkPhase {
		s.fleet.rep.mu.RLock()
		defer s.fleet.rep.mu.RUnlock()
		return s.fleet.rep.originWork["lead"].Phase
	}
	during := proto.WorkPhase("")
	task := PlanTask{TodoID: "todo_x", Title: "Fix the build", RequestGate: "request"} // not started by the owner: refused at once
	s.registerPlanTaskStart(&task, false)
	defer s.taskStarting.Add(-1)
	s.runPlanTaskStart("plan_x", "lead", 0, task, false, func(PlanTask) { during = shown() })
	if during != proto.WorkWorking || shown() != "" || s.originWorkChanged() {
		t.Fatalf("published %q during the start and %q after it", during, shown())
	}
}

// Only a saved plan moves a start into or out of the line.
func TestALostPlanEditLeavesTheLineAlone(t *testing.T) {
	st := lostEditStore{&profileTaskStore{memStore: &memStore{}, plans: map[string]db.TaskPlanRow{}}}
	s, _ := newQuietServiceOn(t, st)
	putTodo(s, Todo{ID: "todo_x", Origin: "lead", Supervision: &Supervision{Supervisor: "lead"}})
	s.todos.bumpGen()
	ctx := t.Context()
	line := &TaskQueue{QueuedAt: time.Now()}
	for _, tc := range []struct {
		before, after *TaskQueue
		phase         proto.WorkPhase
	}{{nil, line, ""}, {line, nil, proto.WorkWorking}} {
		mustDo(t, s.savePlan(ctx, &TaskPlan{ID: "plan_x", Conversation: "lead", State: planStarted, Tasks: []PlanTask{{TodoID: "todo_x", Title: "Fix the build", Queue: tc.before}}}))
		s.tasks.starts.NoteQueued("todo_x", tc.before != nil)
		if err := s.patchPlanTask(ctx, "plan_x", 0, func(pt *PlanTask) { pt.Queue = tc.after }); err == nil {
			t.Fatal("the edit was saved")
		}
		if work, _ := leadShown(s, "lead"); work.Phase != tc.phase {
			t.Fatalf("in line before the lost edit %v: phase %q, want %q", tc.before != nil, work.Phase, tc.phase)
		}
	}
}
