package supervisequeue

import (
	"cmp"

	"github.com/nwverse/persona/server/internal/prompts"
	"github.com/nwverse/persona/server/internal/textfmt"
)

const agentReceiptTitleRunes = 120

// AgentReceipt readdresses text, the end of a card ordinary Agent session on machine (its name for people) raised, to
// who follows the Agent: supervisor, the one of its open task ("" for none), or main for the owner's own answer. to is ""
// when nobody does. todoID and title are the task's, empty without one.
func AgentReceipt(session, machine, todoID, title, supervisor, main, text string, owner bool) (to, receipt string) {
	to = supervisor
	if owner {
		to = cmp.Or(to, main)
	}
	if to == "" || to == session {
		return "", text
	}
	return to, prompts.RenderAgentCardReceipt(prompts.AgentCardReceipt{SessionID: session, Machine: machine, TodoID: todoID,
		Task: textfmt.Clip(textfmt.OneLine(title), agentReceiptTitleRunes), Receipt: text})
}
