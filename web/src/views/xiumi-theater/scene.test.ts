import { describe, expect, it } from "vitest";
import { assistantEntries } from "../../lib/assistant-entries";
import type { TaskPlan } from "../../lib/feed";
import { makeSessionLookup, type Todo } from "../../lib/todos";
import type { Interaction, Session } from "../../lib/types";
import { sceneOf, type SceneInput } from "./scene";

const NOW = Date.parse("2031-05-14T10:00:00Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const A = "direction-a";
const B = "direction-b";

const session = (sid: string, more: Partial<Session> = {}) => ({
  machine_id: "m1", session_id: sid, title: sid, cwd: "/work", state: "working", status: "running", agent: "claude", state_since: ago(5), updated_at: ago(1), ...more,
}) as Session;
const todo = (id: string, title: string, conversation: string, agents: [string, string][] = [], more: Partial<Todo> = {}) => ({
  id, title, origin: conversation, direction_id: conversation, effective_direction_id: conversation, supervision: { supervisor: conversation },
  created_at: ago(60), updated_at: ago(2), agents: agents.map(([machine_id, session_id]) => ({ machine_id, session_id, linked_at: ago(50) })), ...more,
}) as Todo;
const question = (sid: string, more: Partial<Interaction> = {}) => ({
  id: `ask-${sid}`, machine_id: "m1", session_id: sid, kind: "question", created_at: ago(1), questions: [{ question: `Which one, ${sid}?`, options: [] }], ...more,
}) as unknown as Interaction;

function scene({ sid = A, mid = "m1", manager, todos, sessions, interactions = [], ...more }: {
  sid?: string; mid?: string; manager?: string; todos: Todo[]; sessions: Session[]; interactions?: Interaction[];
} & Partial<SceneInput>) {
  const lookup = makeSessionLookup(sessions);
  const plans: Record<string, TaskPlan> = {};
  const entries = assistantEntries({ conversation: sid, conversationMachine: mid, manager, todos, sessions, interactions, plans, feed: [], cards: [], lookup, now: NOW });
  return sceneOf({ mid, sid, manager, isMain: false, entries, asks: [], todos, sessions, lookup, plans, now: NOW, ...more });
}
const keys = (agents: { mid: string; sid: string }[]) => agents.map((agent) => `${agent.mid}/${agent.sid}`);

describe("whose Agent it is", () => {
  it("shows a session handed to another direction only there, though its old task still lists it", () => {
    const moved = session("moved", { todo: { id: "t-b", title: "Implement the import" } });
    const todos = [todo("t-a", "Implement the export", A, [["m1", "moved"]]), todo("t-b", "Implement the import", B, [["m1", "moved"]])];
    expect(scene({ sid: A, todos, sessions: [moved] }).workers).toEqual([]);
    expect(scene({ sid: B, todos, sessions: [moved] }).workers).toMatchObject([{ sid: "moved", job: "Implement the import" }]);
  });

  it("does not keep it in the old direction's coffee corner either", () => {
    const moved = session("moved", { state: "idle", status: "idle", todo: { id: "t-b", title: "Implement the import" } });
    const todos = [todo("t-a", "Implement the export", A, [["m1", "moved"]]), todo("t-b", "Implement the import", B, [["m1", "moved"]])];
    expect(scene({ sid: A, todos, sessions: [moved] }).standby).toEqual([]);
    expect(keys(scene({ sid: B, todos, sessions: [moved] }).standby)).toEqual(["m1/moved"]);
  });

  it("goes by the task that lists it when the one its session names is closed", () => {
    const back = session("back", { todo: { id: "t-old", title: "Old" } });
    const todos = [todo("t-old", "Old", B, [["m1", "back"]], { done_at: ago(500) }), todo("t-a", "Implement the export", A, [["m1", "back"]])];
    expect(keys(scene({ todos, sessions: [back] }).workers)).toEqual(["m1/back"]);
  });

  it("leaves out the conversation itself, and not a session of the same name on another computer", () => {
    const todos = [todo("t-a", "Implement the export", A, [["m1", A], ["m2", A]])];
    expect(keys(scene({ todos, sessions: [session(A), session(A, { machine_id: "m2" })] }).workers)).toEqual([`m2/${A}`]);
  });
});

describe("two assistants with a task of the same name", () => {
  const todos = [
    todo("t1", "Export for the other assistant", A, [], { manager: "second" }),
    todo("t1", "Export for this one", A, [["m1", "builder"]], { manager: "first" }),
    todo("t2", "Translate", A, [], { manager: "first", after: ["t1"] }),
    todo("t1", "Export once more for the other", A, [], { manager: "second" }),
  ];
  const sessions = [session("builder", { manager: "first" })];

  it("names the prerequisite of its own", () => {
    for (const order of [todos, [...todos].reverse()]) {
      expect(scene({ manager: "first", todos: order, sessions }).queue).toMatchObject([{ id: "t2", manager: "first", reason: "after", after: "Export for this one" }]);
    }
  });

  it("lists each waiting task once by its assistant and id", () => {
    const queue = scene({ todos: [todo("q", "Notes", A, [], { manager: "first" })], sessions: [] }).queue;
    expect(queue).toHaveLength(1);
    const input = { todos: [todo("q", "Notes", A, [], { manager: "first" })], sessions: [] };
    const lookup = makeSessionLookup([]);
    const entries = assistantEntries({ conversation: A, conversationMachine: "m1", ...input, interactions: [], plans: {}, feed: [], cards: [], lookup, now: NOW });
    const doubled = { ...entries, running: [...entries.running, ...entries.running] };
    expect(sceneOf({ mid: "m1", sid: A, isMain: false, entries: doubled, asks: [], ...input, lookup, plans: {}, now: NOW }).queue).toHaveLength(1);
  });
});

describe("what waits for the user", () => {
  it("opens a task's card, and counts the cards the chat gives its tray beside the tasks", () => {
    const ask = question("tester");
    const todos = [todo("t1", "Test the login", A, [["m1", "tester"]])];
    const other = question("folded", { folded_under: A });
    const { decisions } = scene({ todos, sessions: [session("tester", { state: "needs_you" })], interactions: [ask], asks: [other] });
    expect(decisions.map((decision) => decision.target)).toEqual([{ kind: "ask", ask: other }, { kind: "ask", ask }]);
  });
});

describe("a brief scene", () => {
  it("has the same numbers and no names", () => {
    const todos = [todo("t1", "Implement the export", A, [["m1", "a"]]), todo("t2", "Tidy up", A, [["m1", "b"]]), todo("t3", "Translate", A)];
    const sessions = [session("a"), session("b", { state: "idle", status: "idle" })];
    const count = (of: ReturnType<typeof scene>) => [of.workers.length, of.standby.length, of.queue.length, of.decisions.length];
    const brief = scene({ todos, sessions, brief: true });
    expect(count(brief)).toEqual(count(scene({ todos, sessions })));
    expect(count(brief)).toEqual([1, 1, 1, 0]);
    expect(brief.workers[0]).toMatchObject({ sid: "a", name: "", job: "" });
  });
});
