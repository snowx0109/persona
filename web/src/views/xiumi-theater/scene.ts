// What the theater shows, from the entries the conversation's own task tray is drawn from (lib/assistant-entries.ts).
// Which task belongs here, and whether it runs, waits for the user or is queued, is the tray's answer and never one of
// this file: it only turns the tray's rows into the Agents behind them. Pure, so that it can be tested without a page.
import { agentName, providerAgent } from "../../lib/agent-kind";
import { isRunningItemActive, taskRequestRouting, type AssistantEntries, type NeedsYouItem, type RunningItem } from "../../lib/assistant-entries";
import { partitionRunningDetails } from "../../lib/assistant-overview";
import { homeSessionKey, sessionKey } from "../../lib/child-sessions";
import { directUserWaiting, projectDirectWaiting, waitingAsks } from "../../lib/direct-waiting";
import type { TaskPlan } from "../../lib/feed";
import { activityOf, sessionTitle } from "../../lib/format";
import { interactionAskLine } from "../../lib/inbox";
import { displayInteractionTitle } from "../../lib/interaction-title";
import { defaultManager, sameManager } from "../../lib/manager-choice";
import { modelDisplayName } from "../../lib/model-display";
import { waitingLine } from "../../lib/todo-lines";
import { agentWaits, interruptedAgent, mostUrgentAgent, type SessionLookup, type Todo, type TodoAgent } from "../../lib/todos";
import { hasActiveAgentWork } from "../../lib/todo-triage";
import type { Interaction, Session } from "../../lib/types";
import { usageLimitAgent } from "../../lib/usage-limit";
import { byPriority, roleOf } from "./seats";
import type { AgentState, Decision, PauseReason, QueuedWork, QueueReason, Scene, TheaterAgent } from "./types";

type TaskWait = Extract<NeedsYouItem, { kind: "task" }>;

export interface SceneInput {
  /** The conversation's computer and session: a session's id alone names it on one computer only. */
  mid: string;
  sid: string;
  /** The assistant shown. A task's id is its own only within one assistant. */
  manager?: string;
  isMain: boolean;
  /** The tray's entries, with the hub's own sorting applied (lib/conversation-tray.ts). */
  entries: AssistantEntries;
  /** The cards the chat hands its own task tray: neither one its turn waits on nor one of a task's. */
  asks: readonly Interaction[];
  /** What the user put off, as the feed store has it. */
  deferred?: Record<string, unknown>;
  todos: readonly Todo[];
  sessions: readonly Session[];
  lookup: SessionLookup;
  plans: Record<string, TaskPlan>;
  now: number;
  /** Only how many of each there are is shown: nothing is named. */
  brief?: boolean;
}

const STRENGTH: Record<AgentState, number> = { standby: 0, working: 1, waiting: 2 };

const time = (...values: (string | undefined)[]) => {
  for (const value of values) {
    const at = Date.parse(value ?? "");
    if (!Number.isNaN(at)) return at;
  }
  return 0;
};

const PAUSE: Partial<Record<string, PauseReason>> = { agent: "agent", external: "external", transient: "retry" };

/** The Agents each task has now. One whose session has moved on to another open task is that task's alone, although the
 *  old one may still list it; the conversation itself can be on a task too, and is the one at the lead's desk. */
function agentsBy({ mid, sid, entries, todos, lookup }: SceneInput) {
  const own = [...entries.needsYou, ...entries.running, ...entries.verify, ...entries.review, ...entries.parked, ...entries.shelved, ...entries.finished]
    .flatMap((item) => (item.kind === "task" ? [item.todo] : []));
  const { homeOf } = taskRequestRouting(own, [], lookup, sid, mid, todos);
  return (todo: Todo) => (todo.agents ?? []).filter((a) => {
    if (a.released_at || a.dismissed_at || a.start_error || (a.machine_id === mid && a.session_id === sid)) return false;
    const home = homeOf(a.machine_id, a.session_id);
    return !home || home === todo.id;
  });
}

const gone = (session: Session | undefined) => Boolean(session?.deleted || session?.archived);

/** An Agent that has stopped and can take a message: its process is there, and no error or usage limit holds it. */
function onStandby(session: Session | undefined): boolean {
  if (!session || interruptedAgent(session) || usageLimitAgent(session)) return false;
  const activity = activityOf(session);
  return activity === "idle" || activity === "unread";
}

/** What brings an Agent back that ended its turn without needing the user. */
function pauseOf(session: Session | undefined, todo: Todo | undefined, lookup: SessionLookup): TheaterAgent["pause"] {
  if (!session || interruptedAgent(session) || usageLimitAgent(session) || !agentWaits(session)) return undefined;
  const reason = (activityOf(session) !== "working" && PAUSE[session.work?.on ?? ""]) || "background";
  const line = reason === "background" ? undefined
    : waitingLine({ ...todo, agents: [{ machine_id: session.machine_id, session_id: session.session_id }] } as Todo, lookup);
  return { reason, ...(line && { line }) };
}

/** The rows that ask for something and the cards beside them, as many as the tray counts (views/assistant/Tasks.tsx). The
 *  main chat lists only what is the user's own. */
function waitingRows({ isMain, entries, asks, deferred }: SceneInput): { rows: NeedsYouItem[]; asks: readonly Interaction[] } {
  if (isMain) {
    const rows = directUserWaiting(entries.needsYou, deferred);
    return { rows, asks: projectDirectWaiting(rows, asks).ownAsks };
  }
  return { rows: entries.needsYou.filter((item) => item.kind !== "task" || item.countsOpen), asks };
}

const askTitle = (ask: Interaction) => interactionAskLine(ask) || displayInteractionTitle(ask);

function decisionOf(item: NeedsYouItem, brief: boolean | undefined): Decision {
  const decision = (title: () => string, target: Decision["target"]): Decision => ({ key: item.key, title: brief ? "" : title(), target });
  switch (item.kind) {
    case "task": {
      const ask = waitingAsks(item)[0];
      return decision(() => item.todo.title, ask ? { kind: "ask", ask } : { kind: "todo", id: item.todo.id, manager: item.todo.manager });
    }
    case "agent":
      return decision(() => sessionTitle(item.session), { kind: "session", session: item.session });
    case "card":
      return decision(() => askTitle(item.card), { kind: "ask", ask: item.card });
    case "plan":
      return decision(() => item.plan.tasks[0]?.title ?? "", { kind: "tray", conversation: item.plan.conversation, manager: item.plan.manager });
    case "message":
      return decision(() => (typeof item.item.body?.text === "string" ? item.item.body.text : ""), { kind: "tray" });
  }
}

function queueOf(input: SceneInput, agentsOf: (todo: Todo) => TodoAgent[]): QueuedWork[] {
  const { entries, todos, sessions, lookup, plans, now } = input;
  const { queued, notStarted, working } = partitionRunningDetails({
    running: entries.running, shelved: entries.shelved, roots: entries.runningRoots, todos, sessions, lookup, plans, now,
  });
  const row = (todo: Todo, reason: QueueReason, after?: string): QueuedWork =>
    ({ key: JSON.stringify([todo.manager || defaultManager(), todo.id]), id: todo.id, manager: todo.manager, title: todo.title, reason, ...(after && { after }) });
  // open work with nobody on it that is neither queued nor untouched: being started, or left behind by a failed start
  const unmanned = working.flatMap((item) => {
    if (item.kind !== "task" || agentsOf(item.todo).length) return [];
    if (item.todo.view?.reason === "starting" || item.todo.start_waiting) return [row(item.todo, "starting")];
    if (isRunningItemActive(item, lookup, plans)) return [];
    return [row(item.todo, item.status === "failed" ? "failed" : "idle")];
  });
  const first = (reason: QueueReason) => unmanned.filter((work) => (work.reason === "starting") === (reason === "starting"));
  const rows = [
    ...first("starting"),
    ...queued.map(({ item, waitingOnTitles }) => row(item.todo, waitingOnTitles.length ? "after" : "queued", waitingOnTitles[0])),
    ...notStarted.map((item) => row(item.todo, "idle")),
    ...first("idle"),
  ];
  const seen = new Set<string>();
  return rows.filter(({ key }) => !seen.has(key) && seen.add(key));
}

export function sceneOf(given: SceneInput): Scene {
  const { manager } = given;
  const input = manager ? {
    ...given, todos: given.todos.filter((todo) => sameManager(todo.manager, manager)), sessions: given.sessions.filter((session) => sameManager(session.manager, manager)),
  } : given;
  const { entries, lookup, plans, brief } = input;
  const agentsOf = agentsBy(input);
  const agents = new Map<string, TheaterAgent>();

  const put = (mid: string, sid: string, state: AgentState, todo?: Todo, linked?: TodoAgent) => {
    if (mid === input.mid && sid === input.sid) return;
    const key = sessionKey(mid, sid);
    const known = agents.get(key);
    if (known && STRENGTH[known.state] >= STRENGTH[state]) return;
    const session = lookup(mid, sid);
    if (gone(session) || (state === "standby" && !onStandby(session))) return;
    const at = time(session?.state_since, session?.updated_at, linked?.linked_at);
    if (brief) {
      agents.set(key, { key, mid, sid, state, name: "", role: "other", job: "", at });
      return;
    }
    const engine = agentName(providerAgent(session?.agent ?? linked?.agent, session?.launcher), session?.agent_label);
    const title = session ? sessionTitle(session) : linked?.title;
    const name = modelDisplayName(session?.model) || engine;
    const pause = state === "working" ? pauseOf(session, todo, lookup) : undefined;
    agents.set(key, {
      key, mid, sid, state, name, at,
      role: roleOf([todo?.title, title], name),
      job: todo?.title || title || "",
      ...(pause && { pause }),
    });
  };

  const putWaiting = (item: TaskWait) => {
    const linked = agentsOf(item.todo);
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

  /** `rest`: whether its Agents with nothing to do may sit in the coffee corner. */
  const putTask = (item: { todo: Todo }, rest: boolean, running?: RunningItem) => {
    const linked = agentsOf(item.todo);
    const active = linked.filter((a) => hasActiveAgentWork({ ...item.todo, agents: [a] }, lookup));
    for (const a of rest ? linked : active) put(a.machine_id, a.session_id, active.includes(a) ? "working" : "standby", item.todo, a);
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
    if (item.kind === "task") putTask(item, true, item);
    else put(item.session.machine_id, item.session.session_id, "working");
  }
  // Finished holds a day's work, without what the user cleared; what was put aside or went quiet has nobody ready for more
  for (const item of [...entries.needsYou, ...entries.verify, ...entries.review, ...entries.finished]) if (item.kind === "task") putTask(item, true);
  for (const item of [...entries.parked, ...entries.shelved]) if (item.kind === "task") putTask(item, false);

  const all = [...agents.values()].sort(byPriority);
  return {
    workers: all.filter((agent) => agent.state !== "standby"),
    standby: all.filter((agent) => agent.state === "standby"),
    queue: queueOf(input, agentsOf),
    decisions: [
      ...asks.map((ask): Decision => ({ key: `ask:${ask.id}`, title: brief ? "" : askTitle(ask), target: { kind: "ask", ask } })),
      ...rows.map((row) => decisionOf(row, brief)),
    ],
  };
}
