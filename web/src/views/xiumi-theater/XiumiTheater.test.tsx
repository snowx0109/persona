// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { getFeedState, loadFeed } from "../../lib/feed";
import { clearFinished, resetClearedFinishedCache } from "../../lib/finished-cleared";
import { openAgent, openTask } from "../../lib/handoff";
import { loadPages } from "../../lib/lazy-page";
import { refresh, refreshTodos, reset, upsertSession } from "../../lib/store";
import type { Todo } from "../../lib/todos";
import type { Interaction, Session } from "../../lib/types";
import { AssistantActionBar } from "../assistant/Tasks";
import { COLLAPSED_KEY, setTheaterCollapsed } from "./collapsed";
import { XiumiTheater } from "./XiumiTheater";
import { XiumiTheaterSlot } from "./XiumiTheaterSlot";

vi.mock("../../lib/handoff", async (original) => ({ ...await original<typeof import("../../lib/handoff")>(), openAgent: vi.fn(), openTask: vi.fn() }));

const scenes = vi.hoisted(() => ({ read: 0, brief: false }));
vi.mock("./use-scene", async (original) => {
  const { useScene } = await original<typeof import("./use-scene")>();
  return { useScene: (...args: Parameters<typeof useScene>) => { scenes.read++; scenes.brief = args[3]; return useScene(...args); } };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
beforeAll(() => loadPages(), 60_000);

const NOW = new Date("2031-05-14T10:00:00Z");
const MAIN = "main-chat";
const DIRECTION = "direction-a";
const OTHER = "direction-b";
const before = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

let todos: Todo[];
let sessions: Session[];
let interactions: Interaction[];
let room: number;
let asks: Interaction[];
let host: HTMLDivElement;
let root: Root;

/** A task of a conversation, with the Agent `sid` on it if one is named. */
function task(id: string, title: string, sid?: string, more: Partial<Todo> = {}, conversation = DIRECTION) {
  todos.push({
    id, title, origin: conversation, direction_id: conversation, effective_direction_id: conversation, supervision: { supervisor: conversation },
    created_at: before(60), updated_at: before(2), ...(sid && { agents: [{ machine_id: "m1", session_id: sid, linked_at: before(60) }] }), ...more,
  } as Todo);
}
function agent(sid: string, state: Session["state"] = "working", more: Partial<Session> = {}) {
  sessions.push({
    machine_id: "m1", session_id: sid, cwd: "/work", title: `${sid} session`, state, status: state === "working" ? "running" : "idle", agent: "claude",
    state_since: before(5), updated_at: before(1), ...more,
  });
}
function question(sid: string, more: Partial<Interaction> = {}) {
  interactions.push({
    id: `ask-${sid}`, machine_id: "m1", session_id: sid, kind: "question", created_at: before(1),
    questions: [{ question: `Which one, ${sid}?`, options: [] }], ...more,
  } as unknown as Interaction);
}

beforeEach(async () => {
  await initI18n("en");
  localStorage.clear();
  setTheaterCollapsed(false);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  [todos, sessions, interactions, asks, room] = [[], [], [], [], 1280];
  resetClearedFinishedCache();
  vi.stubGlobal("innerHeight", 1000);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => room);
  const conversations = [
    { machine_id: "m1", session_id: MAIN, title: "Persona", cwd: "/", state: "idle", status: "idle", assistant: true },
    { machine_id: "m1", session_id: DIRECTION, title: "Trip planning", cwd: "/", state: "idle", status: "idle", assistant: true },
    { machine_id: "m1", session_id: OTHER, title: "Garden plan", cwd: "/", state: "idle", status: "idle", assistant: true },
  ];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const path = String(url);
    const body = path.includes("/push/grading") ? { enabled: false }
      : path.includes("/feed") ? { items: [], plans: {}, task_cards: [] }
      : path.includes("/todos") ? { todos }
      : path.includes("/sessions") ? { sessions }
      : path.includes("/interactions") ? { interactions }
      : /\/assistant(\?|$)/.test(path) ? { manager: "assistant", machine_id: "m1", main: MAIN, leaders: [DIRECTION, OTHER], conversations }
      : {};
    return new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
  }));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  vi.useRealTimers();
  act(() => root.unmount());
  host.remove();
  reset();
  for (const sid of [MAIN, DIRECTION]) {
    delete getFeedState().feeds[sid];
    delete getFeedState().trays[sid];
  }
  vi.mocked(openAgent).mockClear();
  vi.mocked(openTask).mockClear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function draw(sid = DIRECTION, tray = false) {
  await act(async () => {
    await refresh();
    await refreshTodos();
    await loadFeed(sid);
    root.render(<><XiumiTheater mid="m1" sid={sid} asks={asks} />{tray && <AssistantActionBar conversation={sid} ownAsks={asks} />}</>);
  });
  await act(() => vi.dynamicImportSettled());
}
const seat = (station: string) => host.querySelector<HTMLElement>(`.xth-seat[data-station="${station}"]`);
const pose = (station: string) => seat(station)?.querySelector("img[data-on]")?.getAttribute("data-pose");
const plate = (station: string) => seat(station)?.querySelector(".xth-plate")?.textContent;
const beams = () => [...host.querySelectorAll("[data-beam]")].map((beam) => `${beam.getAttribute("data-beam")}:${beam.getAttribute("data-state")}`);
const sum = (what: string) => host.querySelector(`[data-sum="${what}"] b`)?.textContent;
const chips = () => [...host.querySelectorAll(".xth-chip:not(.xth-more)")].map((chip) => chip.textContent);
const menu = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
const click = (el: Element | null | undefined) => act(async () => (el as HTMLElement).click());
const fold = () => host.querySelector<HTMLButtonElement>(".xth-fold")!;
const stage = () => host.querySelector('[data-testid="xiumi-theater-stage"]');

describe("the scene", () => {
  it("seats the direction's Agents by what they do, with one hand up and one at its coffee", async () => {
    agent("reviewer"); task("t1", "Review the export diff", "reviewer");
    agent("builder", "working", { model: "claude-opus-5-6" }); task("t2", "Implement the export", "builder");
    agent("tester", "needs_you"); task("t3", "Test the login", "tester"); question("tester");
    agent("done", "idle", { state_since: before(50) }); task("t4", "Tidy the notes", "done");
    await draw();
    expect([pose("lead"), pose("core"), pose("dev"), pose("astra"), pose("ark")]).toEqual(["dispatch", "working", "working", "waiting", "rest"]);
    expect(plate("lead")).toBe("Trip planningControl deskDispatching · watching 3");
    expect(plate("dev")).toBe("Opus 5.6BuildCoding · Implement the export");
    expect(plate("astra")).toContain("Hand up · waiting for you");
    expect(beams()).toEqual(["core:working", "dev:working", "astra:waiting"]);
    expect([sum("working"), sum("waiting"), sum("standby")]).toEqual(["2", "1", "1"]);
  });

  it("keeps the desks without an Agent empty: no figure, no plate, no beam", async () => {
    agent("builder"); task("t1", "Implement the export", "builder");
    await draw();
    expect(seat("dev")).not.toBeNull();
    expect([seat("core"), seat("astra"), seat("ark")]).toEqual([null, null, null]);
    expect(host.querySelectorAll(".xth-plate")).toHaveLength(2);
    expect(beams()).toEqual(["dev:working"]);
  });

  it("shows only the lead, calm, when nothing runs or waits", async () => {
    await draw();
    expect(pose("lead")).toBe("calm");
    expect(host.querySelectorAll(".xth-seat")).toHaveLength(1);
    expect(beams()).toEqual([]);
    expect(host.querySelector(".xth-queue")?.textContent).toBe("Nothing is running right now");
    expect(host.querySelector(".xth-cta")).toBeNull();
  });

  it("changes an Agent's pose at the same desk as its state changes, and empties the desk when it is let go", async () => {
    agent("builder"); task("t1", "Implement the export", "builder");
    await draw();
    expect(pose("dev")).toBe("working");
    question("builder");
    await draw();
    expect([pose("dev"), beams()]).toEqual(["waiting", ["dev:waiting"]]);
    interactions.length = 0;
    await draw();
    // the hub pushes a session that changed
    await act(async () => upsertSession({ ...sessions[0], state: "idle", status: "idle", state_since: before(0), updated_at: before(0) }));
    expect([seat("dev"), pose("ark"), pose("lead")]).toEqual([null, "ready", "calm"]);
  });

  it("raises the hand of the Agent whose task its supervisor passed up to the user", async () => {
    agent("builder", "idle");
    task("t1", "Implement the export", "builder", { supervision: { supervisor: DIRECTION, state: "needs_user", updated_at: before(1) }, ask: { verdict: "Ship it?", outcome: "decide", asked_at: before(1) } } as Partial<Todo>);
    await draw();
    expect(pose("dev")).toBe("waiting");
    await click(host.querySelector(".xth-cta"));
    expect(openTask).toHaveBeenCalledWith("t1", undefined);
  });

  it("leaves another direction's work out of a direction, and gathers all of it in the main chat", async () => {
    agent("mine"); task("t1", "Implement the export", "mine");
    agent("theirs"); task("t2", "Implement the import", "theirs", {}, OTHER);
    await draw();
    expect(sum("working")).toBe("1");
    expect(plate("dev")).toContain("Implement the export");
    await draw(MAIN);
    expect(sum("working")).toBe("2");
    expect(plate("lead")).toContain("Main chat");
  });

  it("counts what waits and what runs as the conversation's own tray does", async () => {
    agent("a"); task("t1", "Implement the export", "a");
    agent("b", "needs_you"); task("t2", "Test the login", "b"); question("b");
    agent("c", "needs_you"); task("t3", "Review the diff", "c"); question("c");
    task("t4", "Write the notes");
    for (const sid of [DIRECTION, MAIN]) {
      await draw(sid, true);
      expect(sum("waiting")).toBe(host.querySelector('[data-tray-entry="needs"] [data-tray-entry-count]')?.textContent);
      expect(sum("waiting")).toBe("2");
    }
  });
});

describe("what an Agent is there for", () => {
  it("says what an Agent between rounds waits for, without its hand up", async () => {
    agent("builder", "idle", { work: { phase: "blocked", on: "external", line: "the staging deploy" } });
    task("t1", "Implement the export", "builder");
    agent("tester", "idle", { work: { phase: "blocked", on: "agent" } });
    task("t2", "Test the login", "tester");
    await draw();
    expect([pose("dev"), pose("astra")]).toEqual(["working", "working"]);
    expect(plate("dev")).toContain("Waiting on something outside · the staging deploy");
    expect(plate("astra")).toContain("Waiting for another Agent · Test the login");
    expect([sum("working"), sum("waiting")]).toEqual(["2", undefined]);
  });

  it("leaves out sessions that are archived or deleted, whatever their task says", async () => {
    agent("old", "working", { archived: true }); task("t1", "Implement the export", "old");
    agent("gone", "idle", { deleted: true }); task("t2", "Tidy the notes", "gone");
    await draw();
    expect(host.querySelectorAll(".xth-seat")).toHaveLength(1);
  });

  it("keeps the coffee corner for the day's finished work the user has not cleared, and not for work gone quiet", async () => {
    agent("done", "idle"); task("t1", "Tidy the notes", "done", { done_at: before(30), updated_at: before(30) });
    agent("stale", "idle", { state_since: before(5000), updated_at: before(5000) });
    task("t2", "Sort the photos", "stale", { created_at: before(6000), updated_at: before(5000), agents: [{ machine_id: "m1", session_id: "stale", linked_at: before(5000) }] } as Partial<Todo>);
    await draw();
    expect([sum("standby"), seat("ark")?.getAttribute("aria-label")]).toEqual(["1", expect.stringContaining("Tidy the notes")]);
    await act(async () => clearFinished("t1", NOW.getTime()));
    expect(seat("ark")).toBeNull();
  });
});

describe("the chat around it", () => {
  /** A chat that draws again, as it does for each piece of a streaming reply. */
  let stream: (text: string) => void;
  function Chat({ Room }: { Room: typeof XiumiTheater | typeof XiumiTheaterSlot }) {
    const [text, setText] = useState("");
    stream = setText;
    return <><p>{text}</p><Room mid="m1" sid={DIRECTION} asks={[...asks]} /></>;
  }

  it.each([["theater", XiumiTheater], ["slot", XiumiTheaterSlot]] as const)("does not draw the %s again while a reply streams", async (_, Room) => {
    agent("builder"); task("t1", "Implement the export", "builder");
    question("own", { session_id: DIRECTION }); asks = [interactions[0]];
    await draw();
    await act(async () => root.render(<Chat Room={Room} />));
    await act(() => vi.dynamicImportSettled());
    expect(stage()).not.toBeNull();
    scenes.read = 0;
    for (let piece = 0; piece < 30; piece++) act(() => stream(`piece ${piece}`));
    expect(host.querySelector("p")?.textContent).toBe("piece 29");
    expect(scenes.read).toBe(0);
    asks = [];
    act(() => stream("the card is answered"));
    expect(scenes.read).toBeGreaterThan(0);
  });

  it("reads only the numbers while it is folded, until a list is opened", async () => {
    for (const sid of ["a", "b", "c", "d"]) { agent(sid); task(`t-${sid}`, `Implement part ${sid}`, sid); }
    setTheaterCollapsed(true);
    await draw();
    await act(() => new Promise((done) => setTimeout(done, 450)));
    expect([scenes.brief, sum("working")]).toEqual([true, "4"]);
    const more = host.querySelector('[data-testid="xiumi-theater-overflow"]');
    expect(more?.textContent).toBe("+1");
    await click(more);
    expect(scenes.brief).toBe(false);
    expect(menu().map((row) => row.textContent)).toEqual([expect.stringContaining("Implement part")]);
  });

  it("keeps an open list to what is there now, and closes it with its last row", async () => {
    for (const sid of ["a", "b"]) { agent(sid, "needs_you"); task(`t-${sid}`, `Test part ${sid}`, sid); question(sid); }
    for (const id of ["q1", "q2", "q3", "q4", "q5"]) task(id, `Task ${id}`);
    await draw();
    await click(host.querySelector(".xth-more"));
    expect(menu()).toHaveLength(2);
    todos = todos.filter((todo) => todo.id !== "q1");
    await act(async () => refreshTodos());
    expect(menu()).toHaveLength(1);
    todos = todos.filter((todo) => todo.id !== "q2");
    await act(async () => refreshTodos());
    expect(menu()).toHaveLength(0);
    expect(host.querySelector(".xth-more")).toBeNull();
  });
});

describe("more than fits", () => {
  it("seats three and lists the rest behind +N, each a way to its chat", async () => {
    for (const [nth, sid] of ["a", "b", "c", "d", "e"].entries()) {
      agent(sid, "working", { state_since: before(5 + nth) });
      task(`t${nth}`, `Implement part ${sid}`, sid);
    }
    await draw();
    expect(["core", "dev", "astra"].every((desk) => seat(desk))).toBe(true);
    expect(sum("working")).toBe("5");
    const more = host.querySelector('[data-testid="xiumi-theater-overflow"]');
    expect(more?.textContent).toBe("+2");
    await click(more);
    expect(menu().map((row) => row.textContent)).toEqual([expect.stringContaining("Implement part d"), expect.stringContaining("Implement part e")]);
    await click(menu()[0]);
    expect(openAgent).toHaveBeenCalledWith("m1", "d");
  });
});

describe("the queue and the way to what waits", () => {
  it("shows three tasks nobody works on, the rest behind +N, and says why each is there", async () => {
    agent("a"); task("t0", "Implement the export", "a");
    task("t1", "Translate", undefined, { after: ["t0"] });
    for (const id of ["t2", "t3", "t4"]) task(id, `Task ${id}`);
    await draw();
    expect(chips()).toHaveLength(3);
    expect(chips()[0]).toBe("Translateafter Implement the export");
    expect(host.querySelector(".xth-queue-title b")?.textContent).toBe("4");
    expect(sum("standby")).toBeUndefined();
    await click(host.querySelector(".xth-chip"));
    expect(openTask).toHaveBeenLastCalledWith("t1", undefined);
    await click(host.querySelector(".xth-more"));
    expect(menu()).toHaveLength(1);
    await click(menu()[0]);
    expect(vi.mocked(openTask).mock.lastCall?.[0]).toMatch(/^t[234]$/);
  });

  it("goes straight to the one thing that waits, and lists several", async () => {
    agent("b", "needs_you"); task("t1", "Test the login", "b"); question("b");
    await draw();
    expect(host.querySelector(".xth-cta")?.textContent).toBe("1 waiting for you");
    await click(host.querySelector(".xth-cta"));
    expect(openAgent).toHaveBeenLastCalledWith("m1", "b");
    agent("c", "needs_you"); task("t2", "Review the diff", "c"); question("c");
    await draw();
    await click(host.querySelector(".xth-cta"));
    expect(menu()).toHaveLength(2);
    expect(openAgent).toHaveBeenCalledTimes(1);
  });

  it("opens an Agent's chat from its desk", async () => {
    agent("a"); task("t0", "Implement the export", "a");
    agent("idle", "idle"); task("t1", "Tidy the notes", "idle");
    await draw();
    await click(seat("dev"));
    expect(openAgent).toHaveBeenLastCalledWith("m1", "a");
    await click(seat("ark"));
    expect(openAgent).toHaveBeenLastCalledWith("m1", "idle");
    expect(seat("lead")?.tagName).toBe("DIV");
  });
});

describe("folding", () => {
  it("folds to its strip, remembers it, and opens again", async () => {
    agent("a"); task("t0", "Implement the export", "a"); task("t1", "Translate");
    await draw();
    expect(fold().getAttribute("aria-expanded")).toBe("true");
    await click(fold());
    expect(localStorage.getItem(COLLAPSED_KEY)).toBe("1");
    expect(host.querySelector(".xth")?.hasAttribute("data-open")).toBe(false);
    expect([sum("working"), sum("queue")]).toEqual(["1", "1"]);
    await act(() => new Promise((done) => setTimeout(done, 450)));
    expect(stage()).toBeNull();
    act(() => root.unmount());
    root = createRoot(host);
    await draw();
    expect([stage(), fold().getAttribute("aria-expanded")]).toEqual([null, "false"]);
    await click(fold());
    expect(localStorage.getItem(COLLAPSED_KEY)).toBeNull();
    expect(stage()).not.toBeNull();
  });

  /** The chat beside the theater, with these cards in a box too low to read them in. */
  const beside = (...cards: string[]) => {
    const workspace = document.createElement("div");
    workspace.innerHTML = `<div data-chat-pane><div data-chat-dock><div data-scroll-box>${cards.map((id) => `<div data-card="${id}"></div>`).join("")}</div></div></div>`;
    vi.spyOn(workspace.querySelector("[data-scroll-box]")!, "scrollHeight", "get").mockReturnValue(270);
    host.append(workspace);
    return workspace;
  };
  const opened = () => fold().getAttribute("aria-expanded");
  const wait = (ms: number) => act(() => new Promise<void>((done) => setTimeout(done, ms)));

  it("makes way for a card that has no room under it, and keeps the choice", async () => {
    agent("b", "needs_you"); task("t1", "Test the login", "b"); question("b");
    await draw();
    const workspace = beside("ask-b");
    await click(host.querySelector(".xth-cta"));
    await vi.waitFor(() => expect(opened()).toBe("false"));
    expect([localStorage.getItem(COLLAPSED_KEY), vi.mocked(openAgent).mock.calls.length]).toEqual([null, 0]);
    await click(fold());
    expect([opened(), localStorage.getItem(COLLAPSED_KEY)]).toEqual(["true", null]);
    workspace.remove();
  });

  it("opens again when that card and every other is dealt with, not before", async () => {
    agent("b", "needs_you"); task("t1", "Test the login", "b"); question("b");
    await draw();
    const workspace = beside("ask-b");
    await click(host.querySelector(".xth-cta"));
    await vi.waitFor(() => expect(opened()).toBe("false"));
    await wait(450);
    agent("c", "needs_you"); task("t2", "Review the diff", "c"); question("c");
    interactions.shift();
    await draw();
    expect(opened()).toBe("false");
    interactions.length = 0;
    await draw();
    expect([opened(), localStorage.getItem(COLLAPSED_KEY)]).toEqual(["true", null]);
    workspace.remove();
  });

  it("stays folded by the user's choice when the card it made way for goes", async () => {
    agent("b", "needs_you"); task("t1", "Test the login", "b"); question("b");
    await draw();
    const workspace = beside("ask-b");
    await click(host.querySelector(".xth-cta"));
    await vi.waitFor(() => expect(opened()).toBe("false"));
    act(() => setTheaterCollapsed(true));
    interactions.length = 0;
    await draw();
    expect(opened()).toBe("false");
    workspace.remove();
  });

  it("gives up on a card once something else is clicked, or the chat is left", async () => {
    agent("b", "needs_you"); task("t1", "Test the login", "b"); question("b"); task("t2", "Translate");
    await draw();
    const workspace = beside();
    await click(host.querySelector(".xth-cta"));
    await click(host.querySelector(".xth-chip"));
    await wait(900);
    expect([vi.mocked(openTask).mock.calls.length, vi.mocked(openAgent).mock.calls.length]).toEqual([1, 0]);
    await click(host.querySelector(".xth-cta"));
    await draw(MAIN);
    await wait(900);
    expect(openAgent).not.toHaveBeenCalled();
    workspace.remove();
  });

  it("follows another tab's choice", async () => {
    await draw();
    localStorage.setItem(COLLAPSED_KEY, "1");
    await act(async () => window.dispatchEvent(new StorageEvent("storage", { key: COLLAPSED_KEY })));
    expect(fold().getAttribute("aria-expanded")).toBe("false");
  });

  it("holds the choice when the storage takes none", async () => {
    await draw();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
    await click(fold());
    expect(fold().getAttribute("aria-expanded")).toBe("false");
    vi.mocked(Storage.prototype.setItem).mockRestore();
  });

  it("is a strip with a list of everything where the chat is narrow, without touching the choice", async () => {
    room = 390;
    agent("a"); task("t0", "Implement the export", "a"); task("t1", "Translate");
    await draw();
    expect(stage()).toBeNull();
    expect([fold().textContent, fold().getAttribute("aria-expanded")]).toEqual(["List", "false"]);
    expect(fold().getAttribute("aria-label")).toBe("Show the list: Agents, tasks and what waits for you");
    await click(fold());
    expect(fold().getAttribute("aria-expanded")).toBe("true");
    expect(menu()).toHaveLength(2);
    expect(localStorage.getItem(COLLAPSED_KEY)).toBeNull();
  });
});
