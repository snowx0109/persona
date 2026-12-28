package integration_test

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/nwverse/persona/server/internal/assistant"
	"github.com/nwverse/persona/server/internal/assistantwire"
	"github.com/nwverse/persona/server/internal/db"
	devicestate "github.com/nwverse/persona/server/internal/devices"
	"github.com/nwverse/persona/server/internal/node/sessionexec"
	"github.com/nwverse/persona/server/internal/proto"
	"github.com/nwverse/persona/server/internal/rpc"
)

// agentReceiptDevices is one computer whose home is known, so a conversation's directory says whose it is.
type agentReceiptDevices struct{ autoReviewDevices }

func (d agentReceiptDevices) List() []devicestate.Summary {
	return []devicestate.Summary{{ID: "server", Name: "Server", Home: "/home/me", Online: true, Reachable: true}}
}

func (d agentReceiptDevices) Summary(id string) (devicestate.Summary, bool) {
	return d.List()[0], id == "server"
}

// A card's receipt an older manager queued for an ordinary Agent can never be sent: the node has no origin to attest.
// It leaves the Agent's queue by itself, for whoever follows the Agent. Anything else the node refuses that way waits.
func TestQueuedAgentReceiptLeavesTheQueue(t *testing.T) {
	const agent, receipt = "worker-1", "Synthetic watch result"
	for _, tc := range []struct {
		name   string
		head   map[string]any // over the receipt of a card
		row    proto.Session  // over the Agent's row
		task   bool
		to     string // who has the receipt in the end
		queued bool   // it still waits for the target itself
	}{
		{name: "the task's supervisor has it", task: true, to: "lead"},
		{name: "the owner's own answer goes to the main conversation", head: map[string]any{"owner": true}, to: "main"},
		{name: "nobody follows the Agent"},
		{name: "a permission result", head: map[string]any{"from": "approval-result-1"}, task: true, queued: true},
		{name: "a message", head: map[string]any{"tool": "conversation_send"}, task: true, queued: true},
		{name: "an assistant conversation by its directory", row: proto.Session{Cwd: "/home/me/.persona/assistant"}, task: true, queued: true},
		{name: "an assistant conversation waiting for its runtime", row: proto.Session{LogicalPlaceholder: true}, task: true, queued: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				now := time.Now().UTC()
				st := newSetupTestStore()
				hub := newSetupTestHub(newFakeClock(now))
				row := tc.row
				row.SessionID, row.MachineID, row.Status = agent, "server", proto.StatusIdle
				if row.Cwd == "" {
					row.Cwd = "/home/me/code/app"
				}
				hub.sessions = []proto.Session{
					{SessionID: "main", MachineID: "server", Assistant: true, Status: proto.StatusIdle, Cwd: "/home/me/.persona/assistant"},
					{SessionID: "lead", MachineID: "server", Assistant: true, Status: proto.StatusIdle, Cwd: "/home/me/.persona/assistant"},
					row,
				}
				hub.setFail(agent, &rpc.Error{Code: assistantwire.CodeAssistantStartFailed, Message: assistantwire.OriginUnavailableMessage,
					Data: json.RawMessage(`{"reason":"origin_attestation_unavailable","delivered":"none"}`)})
				if tc.task {
					st.todos = []db.TodoRow{{ID: "todo_1", Title: "Fix the login", Origin: "main", CreatedAt: now, UpdatedAt: now}}
					st.agents = []db.TodoAgentRow{{TodoID: "todo_1", MachineID: "server", SessionID: agent, LinkedAt: now, Cwd: row.Cwd}}
					st.supervision = []db.TodoSupervisionRow{{TodoID: "todo_1", Supervisor: "lead", UpdatedAt: now}}
				}
				st.seedSetting("assistant", map[string]any{"machine_id": "server", "main": "main"})
				head := map[string]any{"from": "card-1", "tool": "ask_answer", "text": receipt, "at": now.Add(-time.Hour), "once_id": "receipt-once"}
				for k, v := range tc.head {
					head[k] = v
				}
				st.seedSetting(relaySettingKey, map[string]any{"queue": map[string][]map[string]any{agent: {head}}})
				svc := assistant.New(assistant.Options{Hub: hub, Store: func() assistant.Store { return st }, Logf: t.Logf,
					Devices: agentReceiptDevices{autoReviewDevices{hub: &autoReviewHub{sessions: map[string][]proto.Session{"server": hub.sessions}}}}})
				defer svc.Close()
				for range 4 { // past the first refusal's hold and the next one's
					svc.SessionsChanged(t.Context(), assistant.DeviceSessions{MachineID: "server", Sessions: hub.sessions})
					synctest.Wait()
					<-time.After(time.Minute)
				}
				synctest.Wait()

				if left := len(savedQueueHeads(st, agent)); (left == 1) != tc.queued {
					t.Fatalf("%d messages wait for the target, want one: %v", left, tc.queued)
				}
				if tries := hub.attemptCount(agent); tc.queued && tries < 3 || !tc.queued && tries != 2 {
					t.Fatalf("the target was tried %d times", tries)
				}
				if len(hub.deliveredTo(agent)) != 0 {
					t.Fatal("the refused message was delivered")
				}
				for _, conv := range []string{"main", "lead"} {
					var got []string
					for _, sent := range hub.deliveredTo(conv) {
						if strings.Contains(sent.Text, receipt) {
							got = append(got, sent.Text)
						}
					}
					if conv != tc.to {
						if len(got) != 0 {
							t.Fatalf("%s was told: %q", conv, got)
						}
						continue
					}
					if len(got) != 1 || !strings.Contains(got[0], agent) || strings.Contains(got[0], "todo_1") != tc.task {
						t.Fatalf("%s was told %d times: %q", conv, len(got), got)
					}
				}
			})
		})
	}
}

// Older nodes wrapped a bare origin refusal in their once ledger, marking it delivered "unknown". A receipt already
// stuck in an ordinary Agent's queue with prior doubt metadata still leaves after two refusals instead of looping.
func TestQueuedAgentReceiptLeavesOnLegacyUnknownDelivery(t *testing.T) {
	const agent, receipt = "worker-legacy", "Synthetic card result"
	synctest.Test(t, func(t *testing.T) {
		now := time.Now().UTC()
		var ledger sessionexec.Deliveries
		_, legacyErr := ledger.OnceQueued("legacy-once", func() (sessionexec.QueueReceipt, error) {
			return sessionexec.QueueReceipt{}, errors.New(assistantwire.OriginUnavailableMessage)
		})
		var re *rpc.Error
		if !errors.As(legacyErr, &re) || re.Code != "" || !strings.Contains(string(re.Data), `"delivered":"unknown"`) {
			t.Fatalf("unexpected legacy once error: %#v", legacyErr)
		}

		st := newSetupTestStore()
		hub := newSetupTestHub(newFakeClock(now))
		row := proto.Session{
			SessionID: agent, MachineID: "server", Status: proto.StatusIdle, Cwd: "/home/me/.persona/scratch/todo_1",
		}
		hub.sessions = []proto.Session{
			{SessionID: "main", MachineID: "server", Assistant: true, Status: proto.StatusIdle, Cwd: "/home/me/.persona/assistant"},
			{SessionID: "lead", MachineID: "server", Assistant: true, Status: proto.StatusIdle, Cwd: "/home/me/.persona/assistant"},
			row,
		}
		hub.setFail(agent, legacyErr)
		st.todos = []db.TodoRow{{ID: "todo_1", Title: "Fix the login", Origin: "main", CreatedAt: now.Add(-36 * time.Hour), UpdatedAt: now}}
		st.agents = []db.TodoAgentRow{{TodoID: "todo_1", MachineID: "server", SessionID: agent, LinkedAt: now.Add(-36 * time.Hour), Cwd: row.Cwd}}
		st.supervision = []db.TodoSupervisionRow{{TodoID: "todo_1", Supervisor: "lead", UpdatedAt: now}}
		st.seedSetting("assistant", map[string]any{"machine_id": "server", "main": "main"})
		old := now.Add(-32 * time.Hour)
		head := map[string]any{
			"from": "card-1", "tool": "ask_answer", "text": receipt,
			"at": old, "queued_at": old, "tried_at": now.Add(-20 * time.Second), "doubted_at": old, "looks": 2,
			"once_id": "legacy-once",
		}
		st.seedSetting(relaySettingKey, map[string]any{"queue": map[string][]map[string]any{agent: {head}}})
		svc := assistant.New(assistant.Options{Hub: hub, Store: func() assistant.Store { return st }, Logf: t.Logf,
			Devices: agentReceiptDevices{autoReviewDevices{hub: &autoReviewHub{sessions: map[string][]proto.Session{"server": hub.sessions}}}}})
		defer svc.Close()
		for range 4 {
			svc.SessionsChanged(t.Context(), assistant.DeviceSessions{MachineID: "server", Sessions: hub.sessions})
			synctest.Wait()
			<-time.After(time.Minute)
		}
		synctest.Wait()

		if left := len(savedQueueHeads(st, agent)); left != 0 {
			t.Fatalf("%d messages still wait for %s", left, agent)
		}
		if tries := hub.attemptCount(agent); tries != 2 {
			t.Fatalf("expected 2 refusal attempts, got %d", tries)
		}
		if len(hub.deliveredTo(agent)) != 0 {
			t.Fatal("the refused message was delivered to the Agent")
		}
		var got []string
		for _, sent := range hub.deliveredTo("lead") {
			if strings.Contains(sent.Text, receipt) {
				got = append(got, sent.Text)
			}
		}
		if len(got) != 1 || !strings.Contains(got[0], agent) || !strings.Contains(got[0], "todo_1") {
			t.Fatalf("supervisor got %d receipts: %q", len(got), got)
		}
	})
}

// When a worker task is supervised by a leader Agent (machine/session reference), the card receipt must route to the
// conversation above that leader rather than a queue named after the leader reference.
func TestQueuedAgentReceiptGoesAboveLeaderAgent(t *testing.T) {
	const agent, leaderAgent, receipt = "worker-sub", "leader-agent", "Synthetic leader worker receipt"
	synctest.Test(t, func(t *testing.T) {
		now := time.Now().UTC()
		st := newSetupTestStore()
		hub := newSetupTestHub(newFakeClock(now))
		row := proto.Session{SessionID: agent, MachineID: "server", Status: proto.StatusIdle, Cwd: "/home/me/code/app"}
		hub.sessions = []proto.Session{
			{SessionID: "main", MachineID: "server", Assistant: true, Status: proto.StatusIdle, Cwd: "/home/me/.persona/assistant"},
			{SessionID: "lead", MachineID: "server", Assistant: true, Status: proto.StatusIdle, Cwd: "/home/me/.persona/assistant"},
			{SessionID: leaderAgent, MachineID: "server", Status: proto.StatusIdle, Cwd: "/home/me/code/app"},
			row,
		}
		hub.setFail(agent, &rpc.Error{Code: assistantwire.CodeAssistantStartFailed, Message: assistantwire.OriginUnavailableMessage,
			Data: json.RawMessage(`{"reason":"origin_attestation_unavailable","delivered":"none"}`)})
		st.todos = []db.TodoRow{
			{ID: "todo_lead", Title: "Coordinate rollout", Origin: "lead", CreatedAt: now, UpdatedAt: now},
			{ID: "todo_1", Title: "Run worker check", Origin: "server/" + leaderAgent, CreatedAt: now, UpdatedAt: now},
		}
		st.agents = []db.TodoAgentRow{
			{TodoID: "todo_lead", MachineID: "server", SessionID: leaderAgent, Source: "leader", LinkedAt: now, Cwd: "/home/me/code/app"},
			{TodoID: "todo_1", MachineID: "server", SessionID: agent, LinkedAt: now, Cwd: row.Cwd},
		}
		st.supervision = []db.TodoSupervisionRow{
			{TodoID: "todo_lead", Supervisor: "lead", UpdatedAt: now},
			{TodoID: "todo_1", Supervisor: "server/" + leaderAgent, UpdatedAt: now},
		}
		st.seedSetting("assistant", map[string]any{"machine_id": "server", "main": "main"})
		head := map[string]any{"from": "card-1", "tool": "ask_answer", "text": receipt, "at": now.Add(-time.Hour), "once_id": "leader-receipt-once"}
		st.seedSetting(relaySettingKey, map[string]any{"queue": map[string][]map[string]any{agent: {head}}})
		svc := assistant.New(assistant.Options{Hub: hub, Store: func() assistant.Store { return st }, Logf: t.Logf,
			Devices: agentReceiptDevices{autoReviewDevices{hub: &autoReviewHub{sessions: map[string][]proto.Session{"server": hub.sessions}}}}})
		defer svc.Close()
		for range 4 {
			svc.SessionsChanged(t.Context(), assistant.DeviceSessions{MachineID: "server", Sessions: hub.sessions})
			synctest.Wait()
			<-time.After(time.Minute)
		}
		synctest.Wait()

		if left := len(savedQueueHeads(st, agent)); left != 0 {
			t.Fatalf("%d messages still wait for %s", left, agent)
		}
		if left := len(savedQueueHeads(st, "server/"+leaderAgent)); left != 0 {
			t.Fatalf("receipt was queued under leader reference: %d", left)
		}
		var got []string
		for _, sent := range hub.deliveredTo("lead") {
			if strings.Contains(sent.Text, receipt) {
				got = append(got, sent.Text)
			}
		}
		if len(got) != 1 || !strings.Contains(got[0], agent) || !strings.Contains(got[0], "todo_1") {
			t.Fatalf("conversation above leader got %d receipts: %q", len(got), got)
		}
	})
}
