package integration_test

import (
	"context"
	"encoding/json"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/nwverse/persona/server/internal/assistant"
	"github.com/nwverse/persona/server/internal/assistantwire"
	"github.com/nwverse/persona/server/internal/proto"
	"github.com/nwverse/persona/server/internal/rpc"
	"github.com/nwverse/persona/server/internal/testkit"
)

var reviewedCardID = regexp.MustCompile(`interaction_id="?([\w-]+)`)

// agentReceiptHub refuses assistant.send to one ordinary Agent as its node does, and keeps what the other
// conversations were told.
type agentReceiptHub struct {
	*watchDeadlockHub
	agent string

	recMu   sync.Mutex
	refused int
	told    map[string][]string
}

func (h *agentReceiptHub) DeviceCall(ctx context.Context, p assistant.DeviceCall) (json.RawMessage, error) {
	if p.Method == assistantwire.DeviceAssistantSend {
		var in struct {
			SessionID string `json:"session_id"`
			Text      string `json:"text"`
		}
		_ = json.Unmarshal(p.Params, &in)
		h.recMu.Lock()
		defer h.recMu.Unlock()
		if in.SessionID == h.agent {
			h.refused++
			return nil, &rpc.Error{Code: assistantwire.CodeAssistantStartFailed, Message: assistantwire.OriginUnavailableMessage,
				Data: json.RawMessage(`{"reason":"origin_attestation_unavailable","delivered":"none"}`)}
		}
		h.told[in.SessionID] = append(h.told[in.SessionID], in.Text)
		return json.RawMessage(`{"ok":true}`), nil
	}
	return h.watchDeadlockHub.DeviceCall(ctx, p)
}

// toldAbout is how many messages with every part conversation id was given.
func (h *agentReceiptHub) toldAbout(id string, parts ...string) int {
	h.recMu.Lock()
	defer h.recMu.Unlock()
	n := 0
	for _, text := range h.told[id] {
		all := true
		for _, part := range parts {
			all = all && strings.Contains(text, part)
		}
		if all {
			n++
		}
	}
	return n
}

func (h *agentReceiptHub) refusals() int {
	h.recMu.Lock()
	defer h.recMu.Unlock()
	return h.refused
}

// reviewedCard is the card id the review request conversation id was given names.
func (h *agentReceiptHub) reviewedCard(id string) string {
	h.recMu.Lock()
	defer h.recMu.Unlock()
	for _, text := range h.told[id] {
		if m := reviewedCardID.FindStringSubmatch(text); m != nil {
			return m[1]
		}
	}
	return ""
}

// setupAgentReceiptEnv is setupWatchDeadlockEnv after a manager restart, with watch commands
// waiting for an approval and queue left for the task's Agent.
func setupAgentReceiptEnv(t *testing.T, queue ...map[string]any) (s *assistant.Service, hub *agentReceiptHub, queued func() int, todoID, sid string) {
	t.Helper()
	first, base, database, devs, todoID, sid := setupWatchDeadlockEnv(t)
	first.TurnStarted(t.Context(), assistant.SessionRef{MachineID: "box", SessionID: sid})
	runDoneCheck(t, first, todoID)
	first.Close()
	settings := map[string]any{}
	if _, err := database.Setting(t.Context(), "assistant", &settings); err != nil {
		t.Fatal(err)
	}
	settings["park_watch_auto_approve"] = false
	if err := database.PutSetting(t.Context(), "assistant", settings); err != nil {
		t.Fatal(err)
	}
	if len(queue) > 0 {
		if err := database.PutSetting(t.Context(), "assistant.relay", map[string]any{"queue": map[string]any{sid: queue}}); err != nil {
			t.Fatal(err)
		}
	}
	hub = &agentReceiptHub{watchDeadlockHub: base, agent: sid, told: map[string][]string{}}
	s = newService(assistant.Options{Hub: hub, Devices: devs, Store: func() assistant.Store { return database }, Logf: safeTestLogf(t)})
	t.Cleanup(s.Close)
	queued = func() int {
		var doc struct {
			Queue map[string][]json.RawMessage `json:"queue"`
		}
		if _, err := database.Setting(t.Context(), "assistant.relay", &doc); err != nil {
			t.Fatal(err)
		}
		return len(doc.Queue[sid])
	}
	return s, hub, queued, todoID, sid
}

func acceptAgentReceiptTask(t *testing.T, s *assistant.Service, todoID string) {
	t.Helper()
	if res, err := runToolOn(t, s, "server", "main0001", "task_review", map[string]any{
		"todo_id": todoID, "verdict": "accepted", "note": "Verified the delivery", "checks": acceptChecks(),
	}); err != nil {
		t.Fatalf("accept: %v (%s)", err, res)
	}
	if cur := readStaleTodo(t, s, todoID); cur.DoneAt == nil || cur.Supervision.State != "accepted" {
		t.Fatalf("accept did not close the task: %+v", cur)
	}
}

// The end of a card a task's Agent raised goes to the task's supervisor and never into the Agent's own queue, where no
// node would take it and it would hold the task open.
func TestAgentWatchCardReceiptGoesToTheSupervisor(t *testing.T) {
	for _, tc := range []struct {
		name  string
		allow bool
	}{{"approved", true}, {"declined", false}} {
		t.Run(tc.name, func(t *testing.T) {
			s, hub, queued, todoID, sid := setupAgentReceiptEnv(t)
			_, err := runAgentToolOn(t, s, "box", sid, "report_to_supervisor", map[string]any{
				"kind": "blocked", "text": "Waiting for the checks",
				"watch": map[string]any{
					"condition": map[string]any{"machine": "box", "command": "gh pr checks 42 --repo example/project", "trigger": "changed", "interval_s": 60, "timeout_s": 10},
					"target":    "Checks", "wake": "The checks finish", "until": "1h",
				},
			})
			if err == nil || !strings.Contains(err.Error(), "pending approval") {
				t.Fatalf("an unapproved watch was not held for approval: %v", err)
			}
			card := ""
			waitUntil(t, "the supervisor reviews the watch", func() bool { card = hub.reviewedCard("main0001"); return card != "" })
			if _, err := runToolOn(t, s, "server", "main0001", "interaction_answer", map[string]any{
				"machine": "box", "session_id": sid, "interaction_id": card, "allow": tc.allow, "reason": "Checked the command",
			}); err != nil {
				t.Fatalf("answer the card: %v", err)
			}
			waitUntil(t, "the supervisor has the receipt", func() bool {
				return hub.toldAbout("main0001", "<card_receipt>", sid, todoID) == 1
			})
			if n := hub.refusals(); n != 0 || queued() != 0 {
				t.Fatalf("the Agent was sent its receipt: %d tries, %d queued", n, queued())
			}
			acceptAgentReceiptTask(t, s, todoID)
		})
	}
}

// A receipt an older manager left in the queue of a task's Agent holds the task's round open for good. The next manager
// takes it off by itself, and the task can be accepted.
func TestQueuedAgentCardReceiptStopsHoldingTheTask(t *testing.T) {
	testkit.Slow(t, "waits out the relay's 30-second retry")
	s, hub, queued, todoID, sid := setupAgentReceiptEnv(t, map[string]any{
		"from": "card-1", "tool": "ask_answer", "text": "Synthetic watch result", "at": time.Now().UTC().Add(-time.Hour), "once_id": "receipt-once",
	})
	ctx, ref := t.Context(), assistant.SessionRef{MachineID: "box", SessionID: sid}
	s.TurnStarted(ctx, ref)
	now := time.Now().UTC()
	hub.setItems(sid, closedCodexItems(now, "turn-2", "Round two done.")...)
	row := proto.Session{
		SessionID: sid, MachineID: "box", Agent: "claude", Status: proto.StatusIdle, State: proto.StateIdle, Cwd: "/code/app",
		Capabilities: &proto.SessionCapabilities{Read: true, Send: true}, UpdatedAt: now, Rev: 20,
	}
	hub.setSessions("box", row)
	refresh := func() {
		raw, _ := json.Marshal(map[string]any{"sessions": []proto.Session{row}})
		s.NodeEvent("box", "sessions.changed", raw)
	}
	refresh()
	waitUntil(t, "the first refusal", func() bool { return hub.refusals() == 1 })
	if queued() != 1 {
		t.Fatal("the first refusal already took the receipt off")
	}
	if res, err := runToolOn(t, s, "server", "main0001", "task_review", map[string]any{
		"todo_id": todoID, "verdict": "accepted", "note": "Verified the delivery", "checks": acceptChecks(),
	}); err == nil {
		t.Fatalf("the queued receipt did not hold the task, so this test shows nothing: %s", res)
	}
	if !pollUntilWindow(45*time.Second, func() bool { refresh(); return queued() == 0 }) {
		t.Fatalf("the receipt still waits for the Agent after %d refusals", hub.refusals())
	}
	waitUntil(t, "the supervisor has the receipt", func() bool {
		return hub.toldAbout("main0001", "Synthetic watch result", sid, todoID) == 1
	})
	s.TurnEnded(ctx, ref)
	waitUntil(t, "round two is judged", func() bool { return readStaleTodo(t, s, todoID).Supervision.ResumedAt == nil })
	acceptAgentReceiptTask(t, s, todoID)
}
