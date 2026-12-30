// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { cardState } from "../../lib/card-focus";
import { openAgent, openTask } from "../../lib/handoff";
import { requestDirectWaiting } from "../../lib/direct-waiting";
import { navigate } from "../../lib/router";
import { showSide } from "../../lib/side-panel";
import { getState } from "../../lib/store";
import type { Interaction, Session } from "../../lib/types";
import { toast } from "../../ui/atoms";
import { revealPendingCard } from "../chat/Interactions";
import { openTarget, type Here } from "./targets";

vi.mock("../../lib/handoff", async (original) => ({ ...await original<object>(), openAgent: vi.fn(), openTask: vi.fn() }));
vi.mock("../../lib/direct-waiting", async (original) => ({ ...await original<object>(), requestDirectWaiting: vi.fn() }));
vi.mock("../../lib/router", async (original) => ({ ...await original<object>(), navigate: vi.fn() }));
vi.mock("../../lib/side-panel", async (original) => ({ ...await original<object>(), showSide: vi.fn() }));
vi.mock("../../lib/side-fold", async (original) => ({
  ...await original<object>(), sideFoldOn: () => true, isSide: (s: Interaction) => s.folded_as === "side", foldsUnder: (s: Interaction) => s.folded_under,
}));
vi.mock("../../lib/store", async (original) => {
  const store = await original<typeof import("../../lib/store")>();
  return { ...store, getState: vi.fn(store.getState), getSession: (mid: string, sid: string) => rows.find((row) => row.machine_id === mid && row.session_id === sid) };
});
vi.mock("../../ui/atoms", () => ({ toast: vi.fn() }));
vi.mock("../chat/Interactions", () => ({ revealPendingCard: vi.fn() }));

const HERE = "direction-a";
const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const MAIN = "main-chat";
let rows: Session[];
let here: Here;
let interactions: Interaction[];

const ask = (id: string, sid: string, more: Partial<Interaction> = {}) => {
  const ix = { id, machine_id: "m1", session_id: sid, kind: "question", ...more } as Interaction;
  interactions.push(ix);
  return ix;
};
/** A chat's column as ChatView draws it: the theater's box and, beside it, the workspace with the chat and its composer. */
function chat(...cards: string[]) {
  const column = document.createElement("div");
  column.innerHTML = `<section></section><div class="session-workspace"><div data-chat-pane><div><div data-chat-dock>${
    cards.map((id) => `<div data-card="${id}"></div>`).join("")}</div></div></div></div>`;
  document.body.append(column);
  return column;
}

beforeEach(async () => {
  await initI18n("en");
  interactions = [];
  rows = [{ machine_id: "m1", session_id: "direction-b", assistant: true, title: "B" } as Session];
  const state = getState();
  vi.mocked(getState).mockImplementation(() => ({
    ...state, interactions, todos: [
      { id: "t1", title: "Task", manager: "assistant" },
      { id: "t2", title: "Owned", manager: "assistant", status: "in_progress", origin: HERE, agents: [{ machine_id: "m1", session_id: "tester" }] },
    ] as never,
    assistant: { manager: "assistant", machine_id: "m1", main: MAIN, conversations: rows } as never,
  }));
  chat("elsewhere"); // another chat's composer, first in the page
  here = { mid: "m1", sid: HERE, asks: [], box: chat("mine").querySelector("section"), makeRoom: vi.fn(async () => {}), current: () => true };
});
afterEach(() => {
  document.body.replaceChildren();
  history.replaceState(null, "");
  vi.clearAllMocks();
});

describe("a card", () => {
  it("comes up over this chat's own composer, by the address, and never over another's", async () => {
    await openTarget({ kind: "ask", ask: ask("mine", "worker", { folded_under: HERE }) }, here);
    expect(navigate).toHaveBeenCalledWith("/", false, expect.objectContaining({ card: "mine" }));
    expect(vi.mocked(revealPendingCard).mock.calls).toEqual([[here.box?.parentElement?.querySelector("[data-chat-dock]"), "mine", false]]);
    expect([openAgent, toast].map((fn) => vi.mocked(fn).mock.calls.length)).toEqual([0, 0]);
  });

  it("pages to one of its tasks' cards, whose Agent has a chat of its own", async () => {
    await openTarget({ kind: "ask", ask: ask("mine", "tester", { manager: "assistant" }) }, here);
    expect(navigate).toHaveBeenCalledWith("/", false, expect.objectContaining({ card: "mine" }));
    await openTarget({ kind: "ask", ask: ask("mine", "stranger", { manager: "assistant" }) }, here);
    expect([vi.mocked(revealPendingCard).mock.calls.length, vi.mocked(openAgent).mock.calls]).toEqual([1, [["m1", "stranger"]]]);
  });

  it("brings up a card the chat stacks for another conversation", async () => {
    const card = ask("mine", "background");
    await openTarget({ kind: "ask", ask: card }, { ...here, asks: [card] });
    expect(revealPendingCard).toHaveBeenCalledTimes(1);
  });

  it("has the theater make room when the card's own box is squeezed to a sliver, and only then", async () => {
    const card = ask("mine", "worker", { folded_under: HERE });
    const slot = [...document.querySelectorAll<HTMLElement>('[data-card="mine"]')][0];
    const scroll = document.createElement("div");
    scroll.dataset.scrollBox = "";
    slot.replaceWith(scroll);
    scroll.append(slot);
    vi.spyOn(scroll, "scrollHeight", "get").mockReturnValue(270);
    const height = vi.spyOn(scroll, "clientHeight", "get").mockReturnValue(240);
    await openTarget({ kind: "ask", ask: card }, here);
    expect(here.makeRoom).not.toHaveBeenCalled();
    height.mockReturnValue(8);
    await openTarget({ kind: "ask", ask: card }, here);
    expect(here.makeRoom).toHaveBeenCalledTimes(1);
    expect(revealPendingCard).toHaveBeenCalledTimes(3);
  });

  it("does not take one that a fold keeps out of sight for shown", async () => {
    const card = ask("mine", "worker", { folded_under: HERE });
    const slot = [...document.querySelectorAll<HTMLElement>('[data-card="mine"]')][0];
    const fold = document.createElement("div");
    slot.replaceWith(fold);
    fold.append(slot);
    for (const [hide, open] of [
      [() => fold.setAttribute("inert", ""), () => fold.removeAttribute("inert")],
      [() => { fold.style.gridTemplateRows = "0fr"; }, () => { fold.style.gridTemplateRows = "1fr"; }],
    ]) {
      vi.mocked(openAgent).mockClear();
      hide();
      await openTarget({ kind: "ask", ask: card }, here);
      expect(openAgent).toHaveBeenCalledTimes(1);
      open();
      await openTarget({ kind: "ask", ask: card }, here);
      expect(openAgent).toHaveBeenCalledTimes(1);
    }
  });

  it("opens the chat of the one that asks when this composer has not got it", async () => {
    await openTarget({ kind: "ask", ask: ask("elsewhere", "worker", { folded_under: HERE }) }, here);
    expect(openAgent).toHaveBeenCalledWith("m1", "worker");
  });

  it("opens a side session's beside the chat it folds under", async () => {
    await openTarget({ kind: "ask", ask: ask("s", "side-1", { folded_under: HERE, folded_as: "side" }) }, here);
    expect(showSide).toHaveBeenCalledWith("m1", HERE, "side-1");
  });

  it("opens on the page of the conversation it folds under, with the card in front", async () => {
    await openTarget({ kind: "ask", ask: ask("b1", "worker", { folded_under: "direction-b" }) }, here);
    expect(navigate).toHaveBeenCalledWith(expect.objectContaining({ name: "persona", sid: "direction-b" }), false, expect.objectContaining({ card: "b1" }));
    expect(openAgent).not.toHaveBeenCalled();
  });

  it("opens under its parent Agent, and a card with no session on its own page", async () => {
    await openTarget({ kind: "ask", ask: ask("c1", "child", { folded_under: "parent" }) }, here);
    expect(openAgent).toHaveBeenCalledWith("m1", "parent");
    await openTarget({ kind: "ask", ask: ask("r1", "") }, here);
    expect(navigate).toHaveBeenLastCalledWith({ name: "request", id: "r1" });
  });

  it("says so when it is answered already, or cannot be reached", async () => {
    const answered = ask("a1", "worker");
    interactions = [];
    await openTarget({ kind: "ask", ask: answered }, here);
    expect(toast).toHaveBeenLastCalledWith("Already taken care of");
    await openTarget({ kind: "ask", ask: ask("own", HERE) }, here);
    expect(toast).toHaveBeenLastCalledWith(expect.stringContaining("Couldn't go to it"));
    expect(openAgent).not.toHaveBeenCalled();
  });
});

describe("a card still being brought up", () => {
  const dock = () => here.box!.parentElement!.querySelector<HTMLElement>("[data-chat-dock]")!;
  const quiet = () => expect([openAgent, showSide, toast, here.makeRoom].map((fn) => vi.mocked(fn).mock.calls.length)).toEqual([0, 0, 0, 0]);
  const squeeze = () => {
    const box = document.createElement("div");
    box.dataset.scrollBox = "";
    box.append(...dock().children);
    dock().append(box);
    vi.spyOn(box, "scrollHeight", "get").mockReturnValue(270);
  };

  it("is left for the one clicked after it", async () => {
    let latest = 1;
    const first = openTarget({ kind: "ask", ask: ask("late", "worker", { folded_under: HERE }) }, { ...here, current: () => latest === 1 });
    await pause(120);
    latest = 2;
    const second = openTarget({ kind: "ask", ask: ask("mine", "other", { folded_under: HERE }) }, { ...here, current: () => latest === 2 });
    await Promise.all([first, second]);
    expect(vi.mocked(revealPendingCard).mock.calls).toEqual([[dock(), "mine", false]]);
    quiet();
  });

  it("is let go without a word once it is dealt with", async () => {
    const going = openTarget({ kind: "ask", ask: ask("late", "worker", { folded_under: HERE }) }, here);
    await pause(120);
    interactions = [];
    await going;
    expect(revealPendingCard).not.toHaveBeenCalled();
    quiet();
  });

  it("is let go as quietly when it is dealt with after the last look", async () => {
    vi.useFakeTimers();
    try {
      const going = openTarget({ kind: "ask", ask: ask("late", "worker", { folded_under: HERE }) }, here);
      await vi.advanceTimersByTimeAsync(575); // the last of twelve looks was at 550
      expect(openAgent).not.toHaveBeenCalled();
      interactions = [];
      await vi.advanceTimersByTimeAsync(50);
      await going;
      quiet();
    } finally {
      vi.useRealTimers();
    }
  });

  it("is let go when the chat is left, by its page or by its composer", async () => {
    const card = ask("late", "worker", { folded_under: HERE });
    const going = openTarget({ kind: "ask", ask: card }, here);
    await pause(120);
    history.pushState(null, "", "/elsewhere");
    await going;
    history.pushState(null, "", "/");
    const again = openTarget({ kind: "ask", ask: card }, here);
    await pause(120);
    here.box!.parentElement!.remove();
    await again;
    expect(revealPendingCard).not.toHaveBeenCalled();
    quiet();
  });

  it("is left when the user turns the chat's own pager to another card, by pointer or key", async () => {
    const card = ask("late", "worker", { folded_under: HERE });
    dock().insertAdjacentHTML("beforeend", "<button>next</button>");
    const next = dock().querySelector("button")!;
    next.addEventListener("pointerdown", (event) => event.stopPropagation());
    const [add, remove] = [vi.spyOn(document, "addEventListener"), vi.spyOn(document, "removeEventListener")];
    for (const event of [new Event("pointerdown", { bubbles: true }), new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })]) {
      const going = openTarget({ kind: "ask", ask: card }, here);
      await pause(120);
      next.dispatchEvent(event);
      await going;
    }
    quiet();
    expect(revealPendingCard).not.toHaveBeenCalled();
    expect(remove.mock.calls).toEqual(add.mock.calls);
    expect(add).toHaveBeenCalledTimes(4);
    add.mockRestore();
    remove.mockRestore();
  });

  it("is not left for the key that asked for it, still held", async () => {
    const going = openTarget({ kind: "ask", ask: ask("late", "worker", { folded_under: HERE }) }, here);
    await pause(120);
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true }));
    await going;
    expect(openAgent).toHaveBeenCalledTimes(1);
  });

  it("is left when the same page is sent to another card, and not when an older one comes back", async () => {
    const card = ask("late", "worker", { folded_under: HERE });
    const older = cardState("mine");
    const going = openTarget({ kind: "ask", ask: card }, here);
    await pause(120);
    history.replaceState(cardState("mine"), "");
    await going;
    quiet();
    expect(revealPendingCard).not.toHaveBeenCalled();
    const again = openTarget({ kind: "ask", ask: card }, here);
    await pause(120);
    history.replaceState(older, "");
    await again;
    expect(openAgent).toHaveBeenCalledTimes(1);
  });

  it("is not scrolled to when it goes while the theater folds", async () => {
    squeeze();
    const card = ask("mine", "worker", { folded_under: HERE });
    await openTarget({ kind: "ask", ask: card }, { ...here, makeRoom: async () => { interactions = []; } });
    expect(revealPendingCard).toHaveBeenCalledTimes(1);
    quiet();
  });
});

describe("a session, a task, the tray", () => {
  it("opens the background supervisor as a conversation and an Agent as an Agent", async () => {
    const session = (more: Partial<Session>) => ({ machine_id: "m1", session_id: "s", title: "s", ...more }) as Session;
    await openTarget({ kind: "session", session: session({ session_id: "background", assistant: true }) }, here);
    expect(navigate).toHaveBeenCalledWith(expect.objectContaining({ name: "persona", sid: "background" }));
    await openTarget({ kind: "session", session: session({ session_id: "worker" }) }, here);
    expect(openAgent).toHaveBeenCalledWith("m1", "worker");
  });

  it("opens a task that is still there", async () => {
    await openTarget({ kind: "todo", id: "t1", manager: "assistant" }, here);
    expect(openTask).toHaveBeenCalledWith("t1", "assistant");
    await openTarget({ kind: "todo", id: "gone" }, here);
    expect([vi.mocked(openTask).mock.calls.length, vi.mocked(toast).mock.lastCall?.[0]]).toEqual([1, "Already taken care of"]);
  });

  it("opens the tray where there is one, else the conversation that asks, else says so", async () => {
    await openTarget({ kind: "tray" }, here);
    expect(toast).toHaveBeenLastCalledWith(expect.stringContaining("Couldn't go to it"));
    await openTarget({ kind: "tray", conversation: "direction-b" }, here);
    expect(navigate).toHaveBeenCalledWith(expect.objectContaining({ name: "persona", sid: "direction-b" }));
    expect(requestDirectWaiting).not.toHaveBeenCalled();
    here.box?.parentElement?.querySelector("[data-chat-dock]")?.insertAdjacentHTML("beforeend", '<button data-tray-entry="needs"></button>');
    await openTarget({ kind: "tray" }, here);
    expect(requestDirectWaiting).toHaveBeenCalledWith(HERE);
  });
});
