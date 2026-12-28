package prompts

import (
	"strings"
	"testing"
)

func TestRenderAgentCardReceipt(t *testing.T) {
	receipt := RenderAskLater(AskLater{Internal: true, When: "01-02 15:04", Questions: []string{"Allow gh pr checks 42?"},
		Answers: []AskTodoChoice{{Question: "Allow gh pr checks 42?", Choice: "allowed"}}})
	got := RenderAgentCardReceipt(AgentCardReceipt{SessionID: "worker-1", Machine: "Mac", TodoID: "todo_1", Task: "Fix the login", Receipt: receipt})
	for _, want := range []string{"Agent session worker-1 on Mac for task todo_1 (Fix the login) has ended", "as the supervisor of that task",
		"<card_receipt>\n" + receipt + "\n</card_receipt>", "agent_send", "not a new owner instruction"} {
		if !strings.Contains(got, want) {
			t.Fatalf("missing %q in:\n%s", want, got)
		}
	}
	if got = RenderAgentCardReceipt(AgentCardReceipt{SessionID: "worker-1", Machine: "Mac", Receipt: receipt}); strings.Contains(got, "task ()") || strings.Contains(got, "supervisor of that task") {
		t.Fatalf("an Agent without a task was given one:\n%s", got)
	}
}
