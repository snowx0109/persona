package integration_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/nwverse/persona/server/internal/assistant"
	"github.com/nwverse/persona/server/internal/assistantwire"
)

// slowTranscript holds every read of the worker's transcript for delay, or until its caller gives up; reading hears of
// each read as it starts.
func (e unconfirmedRecoveryEnv) slowTranscript(delay time.Duration, reading func()) {
	e.hub.startMu.Lock()
	defer e.hub.startMu.Unlock()
	e.hub.onDeviceCall = func(ctx context.Context, p assistant.DeviceCall) {
		var in struct {
			SessionID string `json:"session_id"`
		}
		if p.Method != assistantwire.DeviceSessionItems || json.Unmarshal(p.Params, &in) != nil || in.SessionID != e.sid {
			return
		}
		reading()
		select {
		case <-ctx.Done():
		case <-time.After(delay):
		}
	}
}

// A long transcript on a computer behind another node takes seconds to read. The acceptance waits for the worker's final
// report instead of refusing it as unreadable.
func TestAcceptanceWaitsForASlowFinalReport(t *testing.T) {
	e := setupReviewedListOnlyEnv(t)
	e.slowTranscript(2500*time.Millisecond, func() {})
	if err := e.accept(t); err != nil {
		t.Fatalf("a report that takes 2.5s to read held the acceptance: %v", err)
	}
	if verdict, detail := e.lastStoredReview(t); verdict != "accepted" || strings.Contains(detail, "was not read") {
		t.Fatalf("the stored review = %s %q, want accepted with the report read", verdict, detail)
	}
}

// The longer wait still ends with its caller: a cancelled acceptance returns at once and stores nothing.
func TestCancelledAcceptanceStopsReadingAtOnce(t *testing.T) {
	e := setupReviewedListOnlyEnv(t)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	e.slowTranscript(time.Minute, cancel)
	args, err := json.Marshal(map[string]any{
		"todo_id": e.id, "verdict": "accepted", "note": "Verified the delivery", "checks": acceptChecks(),
	})
	if err != nil {
		t.Fatal(err)
	}
	started := time.Now()
	res := e.s.Tool(ctx, assistant.ToolCall{Name: "task_review", MachineID: "server", SessionID: "main0001", Arguments: args})
	if took := time.Since(started); took > 5*time.Second {
		t.Fatalf("the cancelled acceptance went on reading for %s", took)
	}
	if !res.IsError {
		t.Fatal("an acceptance cancelled before the report was read went through")
	}
	if verdict, _ := e.lastStoredReview(t); verdict == "accepted" {
		t.Fatal("a cancelled acceptance was stored")
	}
}
