package book

import (
	"testing"
	"time"

	"github.com/nwverse/persona/server/internal/assistantwire"
)

func TestAtRest(t *testing.T) {
	now := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	agent := []TodoAgent{{MachineID: "m", SessionID: "s"}}
	gone := []TodoAgent{{MachineID: "m", SessionID: "s", ReleasedAt: &now}, {MachineID: "m", SessionID: "s2", DismissedAt: &now}}
	supervised := func(state string, reviews ...TaskReview) *Supervision {
		return &Supervision{Supervisor: "lead", State: state, Reviews: reviews}
	}
	park := TaskReview{At: now, Verdict: ReviewParked}
	ended := park
	ended.ParkEndedAt = now.Add(time.Minute)
	run := func(status assistantwire.TodoExternalRunStatus) *assistantwire.TodoExternalRun {
		return &assistantwire.TodoExternalRun{Status: status}
	}
	for _, tc := range []struct {
		name string
		todo Todo
		want bool
	}{
		{"never started", Todo{Supervision: supervised("")}, true},
		{"never started, unsupervised", Todo{Origin: "lead"}, true},
		{"park ended", Todo{Supervision: supervised("", ended)}, true},
		{"park ended, phase left working", Todo{Supervision: supervised("", ended), Phase: assistantwire.TaskPhaseWorking}, true},
		{"every agent gone", Todo{Supervision: supervised(""), Agents: gone, Phase: assistantwire.TaskPhaseWorking}, true},
		{"outside run ended", Todo{Supervision: supervised(""), ExternalRun: run(assistantwire.TodoExternalRunStatusDone)}, true},

		{"agent without a report yet", Todo{Supervision: supervised(""), Agents: agent}, false},
		{"agent working", Todo{Supervision: supervised(""), Agents: agent, Phase: assistantwire.TaskPhaseWorking}, false},
		{"one agent left", Todo{Supervision: supervised(""), Agents: append(gone[:2:2], agent...)}, false},
		{"preparing", Todo{Supervision: supervised(""), Phase: assistantwire.TaskPhasePreparing}, false},
		{"waiting", Todo{Supervision: supervised(""), Phase: assistantwire.TaskPhaseWaiting}, false},
		{"reviewing", Todo{Supervision: supervised(""), Phase: assistantwire.TaskPhaseReviewing}, false},
		{"parked", Todo{Supervision: supervised(ReviewParked, park)}, false},
		{"pending review", Todo{Supervision: supervised(ReviewPending), Phase: assistantwire.TaskPhaseDone}, false},
		{"needs the owner", Todo{Supervision: supervised(ReviewNeedsUser)}, false},
		{"owner checks", Todo{Supervision: supervised(ReviewUserCheck)}, false},
		{"sent back", Todo{Supervision: supervised("rework")}, false},
		{"failed start", Todo{Supervision: supervised(""), StartError: "failed"}, false},
		{"failed start, closed", Todo{Supervision: supervised(""), StartError: "failed", DoneAt: &now}, false},
		{"outside run active", Todo{Supervision: supervised(""), ExternalRun: run(assistantwire.TodoExternalRunStatusRunning)}, false},
		{"outside run asks", Todo{Supervision: supervised(""), ExternalRun: run(assistantwire.TodoExternalRunStatusWaiting)}, false},
		{"done", Todo{Supervision: supervised(""), DoneAt: &now}, false},
		{"cancelled", Todo{Supervision: supervised(""), CancelledAt: &now}, false},
	} {
		if got := tc.todo.AtRest(); got != tc.want {
			t.Errorf("%s: at rest %v, want %v", tc.name, got, tc.want)
		}
	}
}
