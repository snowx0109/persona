package prompts

// AgentCardReceipt hands the end of a card an ordinary Agent raised to the conversation that follows the Agent. Machine
// is the computer's name for people; TodoID and Task are empty when the Agent has no open task; Receipt is the message
// as it was written for the Agent.
type AgentCardReceipt struct{ SessionID, Machine, TodoID, Task, Receipt string }

func RenderAgentCardReceipt(d AgentCardReceipt) string {
	return render("assistant/agent_card_receipt", d)
}
