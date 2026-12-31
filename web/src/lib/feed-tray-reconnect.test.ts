import { beforeEach, expect, it, vi } from "vitest";
import { credentialOwner } from "./api";
import { computeConversationSubtaskStatuses } from "./conversation-subtask-status";
import type { ConversationTray } from "./conversation-tray-wire";
import { getFeedState } from "./feed";
import type { Todo } from "./todos";

const handlers = vi.hoisted(() => new Map<string, (event: Record<string, unknown>) => void>());
vi.mock("./store", async (original) => ({
  ...await original<typeof import("./store")>(),
  onHubEvent: (type: string, handler: (event: Record<string, unknown>) => void) => handlers.set(type, handler),
}));

const UNOPENED = "dir-unopened";
const OPENED = "dir-opened";
const known = new Set([UNOPENED, OPENED]);

const tray = (rev: number, ...ids: string[]) => ({
  epoch: "run-1",
  rev,
  as_of: 0,
  entries: { running: { n: ids.length, rows: ids.map((id) => ({ key: `task:${id}` })) } },
}) as unknown as ConversationTray;
const push = (conversation: string, next: ConversationTray) =>
  handlers.get("assistant_tray")!({ type: "assistant_tray", conversation, tray: next });
const phase = (conversation: string, todos: Todo[] = []) =>
  computeConversationSubtaskStatuses({ todos, trays: getFeedState().trays, knownConversationIds: known, mainId: "main" }).get(conversation)?.phase;

beforeEach(() => {
  credentialOwner();
  Object.assign(getFeedState(), { feeds: {}, trays: {} });
});

it("stops showing a direction as starting when its task ended while the page was disconnected", () => {
  push(UNOPENED, tray(1, "t-ended"));
  expect(phase(UNOPENED)).toBe("starting");
  handlers.get("hello")!({});
  // The task is closed and past the list's closed window: neither the to-dos nor the direction tree names it.
  expect(phase(UNOPENED)).toBeUndefined();
});

it("keeps showing a task that is still starting or running after a reconnect", () => {
  const todo = (patch: Partial<Todo>) => ({
    id: "t-live", title: "Live", created_at: "2026-12-22T10:00:00Z", updated_at: "2026-12-22T10:00:00Z",
    origin: UNOPENED, ...patch,
  }) as Todo;
  push(UNOPENED, tray(1, "t-live"));
  handlers.get("hello")!({});
  expect(phase(UNOPENED, [todo({ view: { phase: "working", section: "working", reason: "starting", rank: 0 } })])).toBe("starting");
  expect(phase(UNOPENED, [todo({ view: { phase: "working", section: "working", reason: "agent_running", rank: 0 } })])).toBe("running");
  // A task dispatched after the reconnect shows from its tray, before the list has it.
  push(UNOPENED, tray(2, "t-live", "t-new"));
  expect(phase(UNOPENED)).toBe("starting");
});

it("keeps trays on a resumed socket, whose missed pushes are replayed", () => {
  push(UNOPENED, tray(1, "t-starting"));
  handlers.get("hello")!({ resumed: true });
  expect(phase(UNOPENED)).toBe("starting");
});

it("keeps an opened conversation's tray until its feed is read again", async () => {
  Object.assign(getFeedState(), { feeds: { [OPENED]: [] } });
  push(OPENED, tray(1, "t-ended"));
  vi.stubGlobal("fetch", async () => Response.json({ items: [], tray: tray(2) }));
  try {
    handlers.get("hello")!({});
    expect(getFeedState().trays[OPENED]?.rev).toBe(1);
    await vi.waitFor(() => expect(getFeedState().trays[OPENED]?.rev).toBe(2));
    expect(phase(OPENED)).toBeUndefined();
  } finally {
    vi.unstubAllGlobals();
  }
});
