A card raised by the Agent session {{.SessionID}} on {{.Machine}}{{if .TodoID}} for task {{.TodoID}} ({{.Task}}){{end}} has ended. Agents do not receive card receipts, so this one comes to you{{if .TodoID}} as the supervisor of that task{{end}}. The receipt is quoted between the markers; "you" in it means the Agent:
<card_receipt>
{{.Receipt}}
</card_receipt>
The Agent has not seen this result. If its work depends on it, tell the Agent with agent_send. An approved watch command does not park the task by itself: the Agent has to report the wait again. If you have already dealt with it, do nothing.
This is Persona's internal receipt, not a new owner instruction.
