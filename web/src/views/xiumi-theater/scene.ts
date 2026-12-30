// What the theater shows, from the entries the conversation's own task tray is drawn from (lib/assistant-entries.ts).
// Which task belongs here, and whether it runs, waits for the user or is queued, is the tray's answer and never one of
// this file: it only turns the tray's rows into the Agents behind them. Pure, so that it can be tested without a page.
import { agentName, providerAgent } from "../../lib/agent-kind";
import { isRunningItemActive, type AssistantEntries, type NeedsYouItem, type RunningItem } from "../../lib/assistant-entries";
import { partitionRunningDetails } from "../../lib/assistant-overview";
import { homeSessionKey, sessionKey } from "../../lib/child-sessions";
import { decisionKey } from "../../lib/decision-pager";
import { directUserWaiting, projectDirectWaiting, waitingAsks } from "../../lib/direct-waiting";
import type { TaskPlan } from "../../lib/feed";
import { activityOf, sessionTitle } from "../../lib/format";
import { interactionAskLine } from "../../lib/inbox";
import { displayInteractionTitle } from "../../lib/interaction-title";
import { modelDisplayName } from "../../lib/model-display";
import { interruptedAgent, mostUrgentAgent, type SessionLookup, type Todo, type TodoAgent } from "../../lib/todos";
import { hasActiveAgentWork } from "../../lib/todo-triage";
import type { Interaction, Session } from "../../lib/types";
import { usageLimitAgent } from "../../lib/usage-limit";
import { byPriority, roleOf } from "./seats";
import type { AgentState, Decision, QueuedWork, QueueReason, Scene, TheaterAgent } from "./types";

type TaskWait = Extract<NeedsYouItem, { kind: "task" }>;

export interface SceneInput {
  conversation: string;
  isMain: boolean;
  /** The tray's entries, with the hub's own sorting applied (lib/conversation-tray.ts). */
  entries: AssistantEntries;
  /** The cards this conversation itself raised. */
  ownAsks: readonly Interaction[];
  /** What the user put off, as the feed store has it. */
  deferred?: Record<string, unknown>;
  todos: readonly Todo[];
  sessions: readonly Session[];
  lookup: SessionLookup;
  plans: Record<string, TaskPlan>;
  now: number;
}

const STRENGTH: Record<AgentState, number> = { standby: 0, working: 1, waiting: 2 };

const time = (...values: (string | undefined)[]) => {
  for (const value of values) {
    const at = Date.parse(value ?? "");
    if (!Number.isNaN(at)) return at;
  }
  return 0;
};

/** The Agents a task has now. The conversation itself can be one of them; it is the one at the lead's desk. */
const agentsOf = (todo: Todo, conversation: string) =>
  (todo.agents ?? []).filter((a) => !a.released_at && !a.dismissed_at && !a.start_error && a.session_id !== conversation);

/** An Agent that has stopped and can take a message: its process is there, and no error or usage limit holds it. */
function onStandby(session: Session | undefined): boolean {
  if (!session || session.archived || interruptedAgent(session) || usageLimitAgent(session)) return false;
  const activity = activityOf(session);
  return activity === "idle" || activity === "unread";
}

/** The rows that ask for something, as many as the tray counts. The main chat lists only what is the user's own. */
function waitingRows({ isMain, entries, ownAsks, deferred }: SceneInput): { rows: NeedsYouItem[]; asks: readonly Interaction[] } {
  if (isMain) {
    const rows = directUserWaiting(entries.needsYou, deferred);
    return { rows, asks: projectDirectWaiting(rows, ownAsks).ownAsks };
  }
  const rows = entries.needsYou.filter((item) => item.kind !== "task" || item.countsOpen);
  const listed = new Set(rows.flatMap(waitingAsks).map(decisionKey));
  return { rows, asks: ownAsks.filter((ask) => !listed.has(decisionKey(ask))) };
}

function decisionOf(item: NeedsYouItem): Decision {
  switch (item.kind) {
    case "task": {
      const ask = waitingAsks(item)[0];
      return {
        key: item.key, title: item.todo.title,
        target: ask?.session_id ? { kind: "agent", mid: ask.machine_id, sid: ask.session_id } : { kind: "todo", id: item.todo.id, manager: item.todo.manager },
      };
    }
    case "agent":
      return { key: item.key, title: sessionTitle(item.session), target: { kind: "agent", mid: item.session.machine_id, sid: item.session.session_id } };
    case "card":
      return { key: item.key, title: interactionAskLine(item.card) || displayInteractionTitle(item.card), target: { kind: "tray" } };
    case "plan":
      return { key: item.key, title: item.plan.tasks[0]?.title ?? "", target: { kind: "tray" } };
    case "message":
      return { key: item.key, title: typeof item.item.body?.text === "string" ? item.item.body.text : "", target: { kind: "tray" } };
  }
}

function queueOf(input: SceneInput): QueuedWork[] {
  const { entries, todos, sessions, lookup, plans, now } = input;
  const { queued, notStarted, working } = partitionRunningDetails({
    running: entries.running, shelved: entries.shelved, roots: entries.runningRoots, todos, sessions, lookup, plans, now,
  });
  const row = (todo: Todo, reason: QueueReason, after?: string): QueuedWork =>
    ({ key: todo.id, id: todo.id, manager: todo.manager, title: todo.title, reason, ...(after && { after }) });
  // open work with nobody on it that is neither queued nor untouched: being started, or left behind by a failed start
  const unmanned = working.flatMap((item) => {
    if (item.kind !== "task" || agentsOf(item.todo, input.conversation).length) return [];
    if (item.todo.view?.reason === "starting" || item.todo.start_waiting) return [row(item.todo, "starting")];
    if (isRunningItemActive(item, lookup, plans)) return [];
    return [row(item.todo, item.status === "failed" ? "failed" : "idle")];
  });
  const first = (reason: QueueReason) => unmanned.filter((work) => (work.reason === "starting") === (reason === "starting"));
  return [
    ...first("starting"),
    ...queued.map(({ item, waitingOnTitles }) => row(item.todo, waitingOnTitles.length ? "after" : "queued", waitingOnTitles[0])),
    ...notStarted.map((item) => row(item.todo, "idle")),
    ...first("idle"),
  ];
}

export function sceneOf(input: SceneInput): Scene {
  const { conversation, entries, lookup, plans } = input;
  const agents = new Map<string, TheaterAgent>();

  const put = (mid: string, sid: string, state: AgentState, todo?: Todo, linked?: TodoAgent) => {
    if (sid === conversation) return;
    const key = sessionKey(mid, sid);
    const known = agents.get(key);
    if (known && STRENGTH[known.state] >= STRENGTH[state]) return;
    const session = lookup(mid, sid);
    if (state === "standby" && !onStandby(session)) return;
    const engine = agentName(providerAgent(session?.agent ?? linked?.agent, session?.launcher), session?.agent_label);
    const title = session ? sessionTitle(session) : linked?.title;
    const name = modelDisplayName(session?.model) || engine;
    agents.set(key, {
      key, mid, sid, state, name,
      role: roleOf([todo?.title, title], name),
      job: todo?.title || title || "",
      at: time(session?.state_since, session?.updated_at, linked?.linked_at),
    });
  };

  const putWaiting = (item: TaskWait) => {
    const linked = agentsOf(item.todo, conversation);
    const askers = new Set(item.asks.map(homeSessionKey));
    const asking = linked.filter((a) => askers.has(sessionKey(a.machine_id, a.session_id)));
    for (const a of asking) put(a.machine_id, a.session_id, "waiting", item.todo, a);
    if (!asking.length) {
      const ask = item.asks.find((ix) => ix.session_id && lookup(ix.machine_id, ix.session_id));
      // a decision on the task itself has no card: the Agent that brought it there holds up its hand
      const lead = ask || item.steps?.length ? undefined : mostUrgentAgent({ ...item.todo, agents: linked }, lookup)?.agent;
      if (ask) put(ask.machine_id, ask.session_id, "waiting", item.todo);
      else if (lead) put(lead.machine_id, lead.session_id, "waiting", item.todo, lead);
    }
    item.steps?.forEach(putWaiting);
  };

  const putTask = (item: { todo: Todo }, running?: RunningItem) => {
    const linked = agentsOf(item.todo, conversation);
    const active = linked.filter((a) => hasActiveAgentWork({ ...item.todo, agents: [a] }, lookup));
    for (const a of linked) put(a.machine_id, a.session_id, active.includes(a) ? "working" : "standby", item.todo, a);
    // one being started has no session to look up yet
    const next = linked[0];
    if (running && next && !active.length && !lookup(next.machine_id, next.session_id) && isRunningItemActive(running, lookup, plans)) {
      put(next.machine_id, next.session_id, "working", item.todo, next);
    }
  };

  const { rows, asks } = waitingRows(input);
  for (const item of rows) {
    if (item.kind === "task") putWaiting(item);
    else if (item.kind === "agent" && !item.session.assistant) put(item.session.machine_id, item.session.session_id, "waiting");
  }
  for (const item of entries.running) {
    if (item.kind === "task") putTask(item, item);
    else put(item.session.machine_id, item.session.session_id, "working");
  }
  for (const item of [...entries.needsYou, ...entries.verify, ...entries.review, ...entries.parked, ...entries.shelved, ...entries.finished]) {
    if (item.kind === "task") putTask(item);
  }

  const all = [...agents.values()].sort(byPriority);
  return {
    workers: all.filter((agent) => agent.state !== "standby"),
    standby: all.filter((agent) => agent.state === "standby"),
    queue: queueOf(input),
    decisions: [
      ...asks.map((ask): Decision => ({ key: `ask:${ask.id}`, title: interactionAskLine(ask) || displayInteractionTitle(ask), target: { kind: "card", ask } })),
      ...rows.map(decisionOf),
    ],
  };
}
