package supervisequeue

import (
	"strings"
	"testing"
)

func TestAgentReceiptGoesToWhoFollowsTheAgent(t *testing.T) {
	for _, tc := range []struct {
		name, supervisor, main string
		owner                  bool
		want                   string
	}{
		{name: "the supervisor", supervisor: "lead", main: "main", want: "lead"},
		{name: "the supervisor of an answer of the owner's", supervisor: "lead", main: "main", owner: true, want: "lead"},
		{name: "the owner's answer without a task", main: "main", owner: true, want: "main"},
		{name: "nobody without a task", main: "main"},
		{name: "nobody without a main conversation", owner: true},
		{name: "never the Agent itself", supervisor: "worker"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			to, text := AgentReceipt("worker", "Mac", "", "", tc.supervisor, tc.main, "Synthetic result", tc.owner)
			if to != tc.want || !strings.Contains(text, "Synthetic result") || (to != "") != strings.Contains(text, "worker") {
				t.Fatalf("to %q (want %q): %s", to, tc.want, text)
			}
		})
	}
}
