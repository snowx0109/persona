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
import { PETS, setXiumiPetShown, togglePet } from "../../lib/xiumi-pet";
import { focusables } from "../../ui/overlay";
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
let page: HTMLDivElement;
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
  vi.stubGlobal("innerWidth", 1440);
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
  // as in ChatView: what is over the chat, and the chat with its columns
  page = document.createElement("div");
  page.innerHTML = '<div data-chat-call><div data-chat-pane></div><div data-host></div></div>';
  document.body.append(page);
  host = page.querySelector<HTMLDivElement>("[data-host]")!;
  root = createRoot(host);
});

afterEach(() => {
  vi.useRealTimers();
  act(() => root.unmount());
  page.remove();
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

async function draw(sid = DIRECTION, more: { tray?: boolean; directionName?: string } = {}) {
  await act(async () => {
    await refresh();
    await refreshTodos();
    await loadFeed(sid);
    root.render(<><XiumiTheater mid="m1" sid={sid} asks={asks} directionName={more.directionName} />{more.tray && <AssistantActionBar conversation={sid} ownAsks={asks} />}</>);
  });
  await act(() => vi.dynamicImportSettled());
}
const seat = (slot: string) => host.querySelector<HTMLElement>(`.xth-seat[data-slot="${slot}"]`);
const pose = (slot: string) => seat(slot)?.querySelector("img[data-on]")?.getAttribute("data-pose");
const tip = (slot: string) => [...seat(slot)?.querySelector(".xth-tip")?.children ?? []].map((line) => line.textContent);
const beams = () => [...host.querySelectorAll("[data-beam]")].map((beam) => `${beam.getAttribute("data-beam")}:${beam.getAttribute("data-state")}`);
const sum = (what: string) => page.querySelector<HTMLButtonElement>(`[data-sum="${what}"]`);
const count = (what: string) => sum(what)?.textContent.match(/\d+/)?.[0];
const menu = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
const click = (el: Element | null | undefined) => act(async () => (el as HTMLElement).click());
const button = (name: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
const stage = () => host.querySelector('[data-testid="xiumi-theater-stage"]');
const strip = () => page.querySelector('[data-testid="xiumi-theater-strip"]');
const details = () => document.querySelector<HTMLElement>('[data-testid="xiumi-theater-details"]');
const plates = () => [...details()!.querySelectorAll<HTMLElement>(".xth-plate")];
const rows = (part: string) => [...details()!.querySelectorAll<HTMLElement>(`[data-part="${part}"] .xth-row`)];

describe("the loft", () => {
  it("seats the direction's Agents by what they do, with one hand up and one on the sofa", async () => {
    agent("reviewer"); task("t1", "Review the export diff", "reviewer");
    agent("builder", "working", { model: "claude-opus-5-6" }); task("t2", "Implement the export", "builder");
    agent("tester", "needs_you"); task("t3", "Test the login", "tester"); question("tester");
    agent("done", "idle", { state_since: before(50) }); task("t4", "Tidy the notes", "done");
    await draw();
    expect([pose("lead"), pose("desk1"), pose("desk2"), pose("desk3"), pose("sofa")]).toEqual(["working", "working", "working", "need", "idle"]);
    expect(tip("desk1")).toEqual(["Opus 5.6 · Build", "Coding · Implement the export"]);
    expect(tip("desk3")).toEqual([expect.stringContaining("Test"), "Test the login", "Hand up · waiting for you"]);
    expect([...host.querySelectorAll(".xth-hand")].map((hand) => hand.closest<HTMLElement>(".xth-seat")?.dataset.slot)).toEqual(["desk3"]);
    expect(beams()).toEqual(["desk3:waiting", "desk2:working", "desk1:working"]);
    expect([sum("working")?.textContent, sum("waiting")?.textContent, sum("queue"), sum("quiet")]).toEqual(["2 working", "1 for you", null, null]);
  });

  it("draws who is further back first, and has nothing around the picture", async () => {
    for (const [nth, what] of ["Review", "Implement", "Test"].entries()) { agent(`a${nth}`); task(`t${nth}`, `${what} the export`, `a${nth}`); }
    agent("done", "idle"); task("t4", "Tidy the notes", "done");
    await draw();
    expect([...host.querySelectorAll<HTMLElement>(".xth-seat")].map((el) => el.dataset.slot)).toEqual(["lead", "desk3", "desk2", "desk1", "sofa"]);
    expect(host.querySelector(".xth-side h1, .xth-side h2, .xth-side h3, .xth-side header")).toBeNull();
  });

  it("keeps the desks without an Agent empty: no figure and no beam", async () => {
    agent("builder"); task("t1", "Implement the export", "builder");
    await draw();
    expect(seat("desk1")).not.toBeNull();
    expect([seat("desk2"), seat("desk3"), seat("sofa")]).toEqual([null, null, null]);
    expect(beams()).toEqual(["desk1:working"]);
  });

  it("shows only the lead, at rest, and says so in one word when nothing runs or waits", async () => {
    await draw();
    expect(pose("lead")).toBe("idle");
    expect(host.querySelectorAll(".xth-seat")).toHaveLength(1);
    expect(beams()).toEqual([]);
    expect([sum("quiet")?.textContent, sum("working"), sum("waiting"), sum("queue")]).toEqual(["All quiet", null, null, null]);
  });

  it("goes by the direction's own name, and the main chat by its own", async () => {
    await draw(DIRECTION, { directionName: "Trip to Kyoto" });
    expect(tip("lead")[0]).toBe("Trip to Kyoto · Control desk");
    await draw();
    expect(tip("lead")[0]).toBe("Trip planning · Control desk");
    await draw(MAIN, { directionName: "Trip to Kyoto" });
    expect(tip("lead")[0]).toBe("Main chat · Control desk");
  });

  it("changes an Agent's pose at the same desk as its state changes, and empties the desk when it is let go", async () => {
    agent("builder"); task("t1", "Implement the export", "builder");
    await draw();
    expect(pose("desk1")).toBe("working");
    question("builder");
    await draw();
    expect([pose("desk1"), beams()]).toEqual(["need", ["desk1:waiting"]]);
    interactions.length = 0;
    await draw();
    // the hub pushes a session that changed
    await act(async () => upsertSession({ ...sessions[0], state: "idle", status: "idle", state_since: before(0), updated_at: before(0) }));
    expect([seat("desk1"), pose("sofa"), pose("lead")]).toEqual([null, "working", "idle"]);
  });

  it("raises the hand of the Agent whose task its supervisor passed up to the user", async () => {
    agent("builder", "idle");
    task("t1", "Implement the export", "builder", { supervision: { supervisor: DIRECTION, state: "needs_user", updated_at: before(1) }, ask: { verdict: "Ship it?", outcome: "decide", asked_at: before(1) } } as Partial<Todo>);
    await draw();
    expect(pose("desk1")).toBe("need");
    await click(sum("waiting"));
    expect(openTask).toHaveBeenCalledWith("t1", undefined);
  });

  it("leaves another direction's work out of a direction, and gathers all of it in the main chat", async () => {
    agent("mine"); task("t1", "Implement the export", "mine");
    agent("theirs"); task("t2", "Implement the import", "theirs", {}, OTHER);
    await draw();
    expect(count("working")).toBe("1");
    expect(tip("desk1")[1]).toContain("Implement the export");
    await draw(MAIN);
    expect(count("working")).toBe("2");
  });

  it("counts what waits and what runs as the conversation's own tray does", async () => {
    agent("a"); task("t1", "Implement the export", "a");
    agent("b", "needs_you"); task("t2", "Test the login", "b"); question("b");
    agent("c", "needs_you"); task("t3", "Review the diff", "c"); question("c");
    task("t4", "Write the notes");
    for (const sid of [DIRECTION, MAIN]) {
      await draw(sid, { tray: true });
      expect(count("waiting")).toBe(host.querySelector('[data-tray-entry="needs"] [data-tray-entry-count]')?.textContent);
      expect(count("waiting")).toBe("2");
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
    expect([pose("desk1"), pose("desk3")]).toEqual(["working", "working"]);
    expect(tip("desk1")[1]).toBe("Waiting on something outside · the staging deploy");
    expect(tip("desk3")[1]).toBe("Waiting for another Agent · Test the login");
    expect([count("working"), sum("waiting")]).toEqual(["2", null]);
  });

  it("leaves out sessions that are archived or deleted, whatever their task says", async () => {
    agent("old", "working", { archived: true }); task("t1", "Implement the export", "old");
    agent("gone", "idle", { deleted: true }); task("t2", "Tidy the notes", "gone");
    await draw();
    expect(host.querySelectorAll(".xth-seat")).toHaveLength(1);
  });

  it("keeps the sofa for the day's finished work the user has not cleared, and not for work gone quiet", async () => {
    agent("done", "idle"); task("t1", "Tidy the notes", "done", { done_at: before(30), updated_at: before(30) });
    agent("stale", "idle", { state_since: before(5000), updated_at: before(5000) });
    task("t2", "Sort the photos", "stale", { created_at: before(6000), updated_at: before(5000), agents: [{ machine_id: "m1", session_id: "stale", linked_at: before(5000) }] } as Partial<Todo>);
    await draw();
    expect(seat("sofa")?.getAttribute("aria-label")).toContain("Tidy the notes");
    await act(async () => clearFinished("t1", NOW.getTime()));
    expect(seat("sofa")).toBeNull();
  });
});

describe("the chat around it", () => {
  /** A chat that draws again, as it does for each piece of a streaming reply. */
  let stream: (text: string) => void;
  function Chat({ Room }: { Room: typeof XiumiTheater | typeof XiumiTheaterSlot }) {
    const [text, setText] = useState("");
    stream = setText;
    return <><p>{text}</p><Room mid="m1" sid={DIRECTION} asks={[...asks]} directionName="Trip to Kyoto" /></>;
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

  it("is one line over the chat where that is narrow, which opens everything in a dialog", async () => {
    room = 390;
    agent("a"); task("t0", "Implement the export", "a"); task("t1", "Translate");
    await draw();
    expect(stage()).toBeNull();
    expect(strip()?.parentElement?.nextElementSibling).toBe(page.querySelector("[data-chat-call]"));
    expect(scenes.brief).toBe(true);
    await click(sum("working"));
    expect(details()?.querySelector('[data-testid="xiumi-theater-stage"]')).not.toBeNull();
    expect(scenes.brief).toBe(false);
    act(() => root.render(null));
    expect([strip(), page.children.length]).toEqual([null, 1]);
  });

  it("gives the line over the chat back when the window grows, and leaves the choice alone", async () => {
    room = 390;
    await draw();
    expect(strip()).not.toBeNull();
    room = 1280;
    act(() => { window.dispatchEvent(new Event("resize")); });
    expect([strip(), stage() !== null, localStorage.getItem(COLLAPSED_KEY)]).toEqual([null, true, null]);
  });
});

describe("the way to the details", () => {
  const enter = () => page.querySelector<HTMLButtonElement>('[data-testid="xiumi-theater-strip"] button[aria-label="Enlarge"]');

  it.each([["nothing", 0, 0, 0], ["only what waits", 0, 1, 0], ["several that wait", 0, 2, 0], ["work", 1, 0, 0], ["tasks to dispatch", 0, 0, 1], ["everything", 1, 1, 1]])(
    "is on the line over a narrow chat with %s", async (_, working, waiting, queued) => {
      room = 390;
      for (let i = 0; i < working; i++) { agent(`w${i}`); task(`tw${i}`, `Implement ${i}`, `w${i}`); }
      for (let i = 0; i < waiting; i++) { agent(`a${i}`, "needs_you"); task(`ta${i}`, `Test ${i}`, `a${i}`); question(`a${i}`); }
      for (let i = 0; i < queued; i++) task(`q${i}`, `Task ${i}`);
      await draw();
      expect([count("working") ?? "0", count("waiting") ?? "0", count("queue") ?? "0"]).toEqual([working, waiting, queued].map(String));
      await click(enter());
      expect(details()).not.toBeNull();
      expect([menu().length, vi.mocked(openAgent).mock.calls.length]).toEqual([0, 0]);
    });

  it("is not there twice where the loft has its own", async () => {
    await draw();
    expect(host.querySelectorAll('button[aria-label="Enlarge"]')).toHaveLength(1);
  });

  /** jsdom lays nothing out, and Tab goes only to what is drawn. */
  const drawnAll = () => vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([new DOMRect()] as unknown as DOMRectList);
  const tab = (shiftKey: boolean) => {
    const event = new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true });
    act(() => { document.activeElement!.dispatchEvent(event); });
    return event.defaultPrevented;
  };

  it("keeps Tab inside when the details have no control but their own close", async () => {
    await draw();
    await click(button("Enlarge"));
    drawnAll();
    const dialog = details()!.closest<HTMLElement>('[role="dialog"]')!;
    expect(dialog.querySelectorAll(".xth-pet")).toHaveLength(4);
    const close = dialog.querySelector("button")!;
    expect(focusables(dialog)).toEqual([close]);
    close.focus();
    for (const back of [false, true]) expect([tab(back), document.activeElement]).toEqual([true, close]);
  });

  const escape = () => act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
  const resize = (to: number) => act(async () => { room = to; window.dispatchEvent(new Event("resize")); });

  it("gives the focus back to what opened them", async () => {
    await draw();
    button("Enlarge")!.focus();
    await click(button("Enlarge"));
    await escape();
    expect(document.activeElement).toBe(button("Enlarge"));
  });

  it("gives it to what opens them now when the window has another width by then", async () => {
    await draw();
    button("Enlarge")!.focus();
    await click(button("Enlarge"));
    await resize(390);
    await escape();
    expect(enter()).not.toBeNull();
    expect(document.activeElement).toBe(enter());
    await click(enter());
    await resize(1280);
    await escape();
    expect(document.activeElement).toBe(button("Enlarge"));
  });

  it("leaves it where something else took it", async () => {
    await draw();
    button("Enlarge")!.focus();
    await click(button("Enlarge"));
    await resize(390);
    const field = page.appendChild(document.createElement("input"));
    field.focus();
    await escape();
    expect(document.activeElement).toBe(field);
  });
});

describe("what waits for the user", () => {
  it("goes straight to the one thing that waits, and lists several", async () => {
    agent("b", "needs_you"); task("t1", "Test the login", "b"); question("b");
    await draw();
    await click(sum("waiting"));
    expect(openAgent).toHaveBeenLastCalledWith("m1", "b");
    agent("c", "needs_you"); task("t2", "Review the diff", "c"); question("c");
    await draw();
    expect(sum("waiting")?.getAttribute("aria-expanded")).toBe("false");
    await click(sum("waiting"));
    expect([menu().length, sum("waiting")?.getAttribute("aria-expanded")]).toEqual([2, "true"]);
    expect(openAgent).toHaveBeenCalledTimes(1);
    await click(menu()[1]);
    expect(openAgent).toHaveBeenCalledTimes(2);
  });

  it("keeps an open list to what waits now, and closes it with its last row", async () => {
    for (const sid of ["a", "b", "c"]) { agent(sid, "needs_you"); task(`t-${sid}`, `Test part ${sid}`, sid); question(sid); }
    await draw();
    await click(sum("waiting"));
    expect(menu()).toHaveLength(3);
    const answered = async (sid: string) => {
      interactions = interactions.filter((ask) => ask.session_id !== sid);
      await draw();
      await act(async () => upsertSession({ ...sessions.find((s) => s.session_id === sid)!, state: "working", status: "running", updated_at: before(0) }));
    };
    await answered("a");
    expect(menu()).toHaveLength(2);
    await answered("b");
    await answered("c");
    expect([menu().length, sum("waiting")]).toEqual([0, null]);
  });

  it("gives up on a card once something else is clicked, or the chat is left", async () => {
    agent("b", "needs_you"); task("t1", "Test the login", "b"); question("b");
    agent("a"); task("t2", "Implement the export", "a");
    await draw();
    const pane = page.querySelector("[data-chat-pane]")!;
    pane.innerHTML = "<div data-chat-dock></div>"; // the card has not come up yet
    const wait = (ms: number) => act(() => new Promise<void>((done) => setTimeout(done, ms)));
    await click(sum("waiting"));
    await click(seat("desk1"));
    await wait(900);
    expect(vi.mocked(openAgent).mock.calls).toEqual([["m1", "a"]]);
    await click(sum("waiting"));
    await draw(MAIN);
    await wait(900);
    expect(openAgent).toHaveBeenCalledTimes(1);
  });
});

describe("the details", () => {
  it("names everybody, with what waits and every task nobody works on yet", async () => {
    for (const [nth, sid] of ["a", "b", "c", "d", "e"].entries()) {
      agent(sid, "working", { state_since: before(5 + nth) });
      task(`t${nth}`, `Implement part ${sid}`, sid);
    }
    agent("f", "needs_you"); task("tf", "Test the login", "f"); question("f");
    task("q1", "Translate", undefined, { after: ["t0"] });
    for (const id of ["q2", "q3", "q4"]) task(id, `Task ${id}`);
    await draw(DIRECTION, { directionName: "Trip to Kyoto" });
    expect([count("working"), count("queue")]).toEqual(["5", "4"]);
    await click(button("Enlarge"));
    expect(plates()).toHaveLength(7);
    expect(plates()[0].textContent).toContain("Trip to Kyoto");
    for (const sid of ["a", "b", "c", "d", "e"]) expect(plates().some((plate) => plate.textContent.includes(`Implement part ${sid}`))).toBe(true);
    expect(rows("decisions")).toHaveLength(1);
    expect(rows("queue")).toHaveLength(4);
    expect(rows("queue").map((row) => row.textContent)).toContain("Translateafter Implement part a");
  });

  it("opens an Agent, a task and what waits, and is out of the way when it does", async () => {
    agent("a"); task("t0", "Implement the export", "a"); task("t1", "Translate");
    agent("f", "needs_you"); task("tf", "Test the login", "f"); question("f");
    await draw();
    for (const [what, done] of [
      [() => plates().find((plate) => plate.textContent.includes("Implement the export")), () => expect(openAgent).toHaveBeenLastCalledWith("m1", "a")],
      [() => rows("queue")[0], () => expect(openTask).toHaveBeenLastCalledWith("t1", undefined)],
      [() => rows("decisions")[0], () => expect(openAgent).toHaveBeenLastCalledWith("m1", "f")],
    ] as const) {
      await click(button("Enlarge"));
      await click(what());
      await vi.waitFor(() => expect(details()).toBeNull());
      done();
    }
  });

  it("says so when every task is with an Agent", async () => {
    await draw();
    await click(sum("quiet"));
    expect(details()?.querySelector('[data-part="queue"] p')?.textContent).toBe("Everything is dispatched");
    expect(details()?.querySelector('[data-part="decisions"]')).toBeNull();
  });
});

describe("opening from the loft", () => {
  it("opens an Agent's chat from its desk and from the sofa; the lead is no button", async () => {
    agent("a"); task("t0", "Implement the export", "a");
    agent("idle", "idle"); task("t1", "Tidy the notes", "idle");
    await draw();
    await click(seat("desk1"));
    expect(openAgent).toHaveBeenLastCalledWith("m1", "a");
    await click(seat("sofa"));
    expect(openAgent).toHaveBeenLastCalledWith("m1", "idle");
    expect(seat("lead")?.tagName).toBe("DIV");
  });
});

describe("folding", () => {
  it("leaves only the way back, remembers it, and opens again", async () => {
    agent("a"); task("t0", "Implement the export", "a");
    await draw();
    await click(button("Collapse"));
    expect(localStorage.getItem(COLLAPSED_KEY)).toBe("1");
    expect([stage(), host.querySelector(".xth-side")?.hasAttribute("data-open"), host.querySelectorAll("button").length]).toEqual([null, false, 1]);
    expect(scenes.brief).toBe(true);
    act(() => root.unmount());
    root = createRoot(host);
    await draw();
    expect(stage()).toBeNull();
    await click(button("Expand"));
    expect(localStorage.getItem(COLLAPSED_KEY)).toBeNull();
    expect(stage()).not.toBeNull();
  });

  it("says on the way back that something waits", async () => {
    setTheaterCollapsed(true);
    await draw();
    expect(button("Expand")?.hasAttribute("data-waiting")).toBe(false);
    agent("b", "needs_you"); task("t1", "Test the login", "b"); question("b");
    await draw();
    expect(button("Expand")?.hasAttribute("data-waiting")).toBe(true);
  });

  it("follows another tab's choice", async () => {
    await draw();
    localStorage.setItem(COLLAPSED_KEY, "1");
    await act(async () => window.dispatchEvent(new StorageEvent("storage", { key: COLLAPSED_KEY })));
    expect(stage()).toBeNull();
  });

  it("holds the choice when the storage takes none", async () => {
    await draw();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
    await click(button("Collapse"));
    expect(stage()).toBeNull();
    vi.mocked(Storage.prototype.setItem).mockRestore();
  });
});

describe("the pets at home", () => {
  const pets = () => [...host.querySelectorAll<HTMLElement>(".xth-pet")].map((pet) => pet.dataset.petName).sort();

  it("has the chosen ones in the loft, and none when they are turned off", async () => {
    await draw();
    expect(pets()).toEqual([...PETS].sort());
    await act(async () => togglePet("naixi"));
    expect(pets()).toEqual(["guaiguai", "xiumi", "xueli"]);
    await act(async () => setXiumiPetShown(false));
    expect(pets()).toEqual([]);
    await act(async () => { setXiumiPetShown(true); togglePet("naixi"); });
  });

  it("answers a stroke with a heart, and goes nowhere", async () => {
    await draw();
    const at = location.href;
    await click(host.querySelector('.xth-pet[data-pet-name="xiumi"] [role="img"]'));
    expect(host.querySelector('.xth-pet[data-pet-name="xiumi"] [data-bubble="heart"], .xth-pet[data-pet-name="xiumi"] .xiumi-bubble')).not.toBeNull();
    expect([location.href, vi.mocked(openAgent).mock.calls.length]).toEqual([at, 0]);
  });
});
