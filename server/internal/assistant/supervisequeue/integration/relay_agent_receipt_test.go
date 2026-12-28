package integration_test

import (
	"encoding/json"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/nwverse/persona/server/internal/assistant"
	"github.com/nwverse/persona/server/internal/assistantwire"
	"github.com/nwverse/persona/server/internal/db"
	devicestate "github.com/nwverse/persona/server/internal/devices"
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
