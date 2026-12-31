// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearConversationDeletions, rememberConversationDeleted } from "./conversation-deleted";
import { credentialOwner, setPairedToken, setToken } from "./api";
import { computeConversationSubtaskStatuses } from "./conversation-subtask-status";
import type { ConversationTray } from "./conversation-tray-wire";
import { getFeedState, loadFeed } from "./feed";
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

describe("a reconnect that lost events while an opened conversation's read is out", () => {
  /** Answers each feed read by hand, in the order they were asked. */
  const feedReads = () => {
    const reads: { url: string; answer: (rev: number) => void; fail: () => void }[] = [];
    vi.stubGlobal("fetch", (url: string) => new Promise<Response>((resolve, reject) => {
      reads.push({
        url: String(url),
        answer: (rev) => resolve(Response.json({ items: [], tray: tray(rev) })),
        fail: () => reject(new TypeError("Failed to fetch")),
      });
    }));
    return reads;
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  const rev = () => getFeedState().trays[OPENED]?.rev;

  beforeEach(() => {
    Object.assign(getFeedState(), { feeds: { [OPENED]: [] }, trays: {} });
    push(OPENED, tray(1, "t-ended"));
  });
  afterEach(() => {
    clearConversationDeletions();
    vi.unstubAllGlobals();
  });

  it("reads once more when the read under way fails", async () => {
    const reads = feedReads();
    const first = loadFeed(OPENED);
    await vi.waitFor(() => expect(reads).toHaveLength(1));
    handlers.get("hello")!({});
    reads[0].fail();
    await vi.waitFor(() => expect(reads).toHaveLength(2));
    reads[1].answer(2);
    await first;
    expect(rev()).toBe(2);
    expect(phase(OPENED)).toBeUndefined();
    await settle();
    expect(reads).toHaveLength(2);
  });

  it("stops when that read fails too, and the next reconnect reads again", async () => {
    const reads = feedReads();
    const first = loadFeed(OPENED);
    await vi.waitFor(() => expect(reads).toHaveLength(1));
    handlers.get("hello")!({});
    handlers.get("hello")!({});
    reads[0].fail();
    await vi.waitFor(() => expect(reads).toHaveLength(2));
    reads[1].fail();
    await first;
    await settle();
    expect(reads).toHaveLength(2);
    expect(rev()).toBe(1);
    handlers.get("hello")!({});
    await vi.waitFor(() => expect(reads).toHaveLength(3));
    reads[2].answer(3);
    await vi.waitFor(() => expect(rev()).toBe(3));
  });

  it("keeps the reconnect's read when another ask follows it", async () => {
    const reads = feedReads();
    const first = loadFeed(OPENED);
    await vi.waitFor(() => expect(reads).toHaveLength(1));
    handlers.get("hello")!({});
    void loadFeed(OPENED);
    reads[0].fail();
    await vi.waitFor(() => expect(reads).toHaveLength(2));
    reads[1].answer(2);
    await first;
    expect(rev()).toBe(2);
  });

  it("does not read again after a failure nobody reconnected during", async () => {
    const reads = feedReads();
    const first = loadFeed(OPENED);
    await vi.waitFor(() => expect(reads).toHaveLength(1));
    void loadFeed(OPENED);
    handlers.get("hello")!({ resumed: true });
    reads[0].fail();
    await first;
    await settle();
    expect(reads).toHaveLength(1);
  });

  it("drops the read when the conversation is deleted meanwhile", async () => {
    const reads = feedReads();
    const first = loadFeed(OPENED);
    await vi.waitFor(() => expect(reads).toHaveLength(1));
    handlers.get("hello")!({});
    rememberConversationDeleted("claude", OPENED);
    reads[0].fail();
    await first;
    await settle();
    expect(reads).toHaveLength(1);
  });

  it("drops the read when the account changes meanwhile", async () => {
    const reads = feedReads();
    const first = loadFeed(OPENED);
    await vi.waitFor(() => expect(reads).toHaveLength(1));
    handlers.get("hello")!({});
    setPairedToken("another-account");
    try {
      reads[0].fail();
      await first;
      await settle();
      expect(reads).toHaveLength(1);
      expect(getFeedState().feeds[OPENED]).toBeUndefined();
    } finally {
      setToken("");
    }
  });
});

describe("an account changed while a reconnect's reads fill every slot", () => {
  type Read = { account: string; conversation: string; answer: () => void; fail: () => void };
  let account = "";
  let reads: Read[];
  const use = (token: string) => {
    account = token;
    setPairedToken(token);
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  /** The account on screen has these conversations open when its socket comes back without the events it missed. */
  const reconnect = (count: number) => {
    credentialOwner();
    const ids = Array.from({ length: count }, (_, n) => `${account}-${n}`);
    Object.assign(getFeedState(), { feeds: Object.fromEntries(ids.map((id) => [id, []])), trays: {} });
    handlers.get("hello")!({});
    return ids;
  };
  const of = (token: string) => reads.filter((read) => read.account === token);
  const conversations = (token: string) => of(token).map((read) => read.conversation);
  /** Answers the account's reads as they come and reports the most that were ever out together. */
  const drain = async (token: string, from = 0) => {
    let most = 0;
    for (let done = from; done < of(token).length;) {
      most = Math.max(most, of(token).length - done);
      of(token)[done++].answer();
      await settle();
    }
    return most;
  };

  beforeEach(() => {
    reads = [];
    vi.stubGlobal("fetch", (url: string) => new Promise<Response>((resolve, reject) => {
      reads.push({
        account,
        conversation: /conversations\/([^/]+)\/feed/.exec(String(url))?.[1] ?? "",
        answer: () => resolve(Response.json({ items: [], tray: tray(2) })),
        fail: () => reject(new TypeError("Failed to fetch")),
      });
    }));
    use("before");
  });
  afterEach(() => {
    setToken("");
    vi.unstubAllGlobals();
  });

  it.each(["answer", "fail"] as const)("reads every conversation of the new account when the old reads %s late", async (end) => {
    reconnect(6);
    await vi.waitFor(() => expect(of("before")).toHaveLength(4));
    use("after");
    const ids = reconnect(6);
    await settle();
    // the old account's reads hold none of the new one's slots
    expect(of("after")).toHaveLength(4);
    for (const read of of("before")) read[end]();
    await settle();
    // nor do they give any back that they never took from it
    expect(of("after")).toHaveLength(4);
    expect(await drain("after")).toBe(4);
    expect(conversations("after").sort()).toEqual(ids);
    expect(of("before")).toHaveLength(4);
    // the next reconnect still runs four at a time
    reconnect(6);
    await settle();
    expect(of("after")).toHaveLength(10);
    expect(await drain("after", 6)).toBe(4);
    expect(of("after")).toHaveLength(12);
  });

  it("starts over when the first account comes back while its earlier reads are still out", async () => {
    reconnect(6);
    await vi.waitFor(() => expect(of("before")).toHaveLength(4));
    use("after");
    reconnect(5);
    await settle();
    expect(of("after")).toHaveLength(4);
    use("before");
    const ids = reconnect(6);
    await settle();
    expect(of("before")).toHaveLength(8);
    of("before")[0].answer();
    of("before")[1].fail();
    of("before")[2].answer();
    of("before")[3].fail();
    of("after").forEach((read, n) => (n % 2 ? read.fail() : read.answer()));
    await settle();
    expect(of("before")).toHaveLength(8);
    expect(of("after")).toHaveLength(4);
    expect(await drain("before", 4)).toBe(4);
    expect(conversations("before").slice(4).sort()).toEqual(ids);
  });
});
