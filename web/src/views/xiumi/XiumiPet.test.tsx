// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "../../i18n";
import type { Session } from "../../lib/types";
import { LOOK_MS, SETTLE_MS, setXiumiPetShown, STRETCH_MS } from "../../lib/xiumi-pet";
import { CAT } from "./pet-play";
import { dice } from "../../test/seeded-random";

const seen = vi.hoisted(() => ({
  main: undefined as Partial<Session> | undefined,
  waiting: 0,
  badge: 0,
  reduced: false,
  fail: false,
}));
vi.mock("../../lib/store", async (original) => ({
  ...await original<typeof import("../../lib/store")>(),
  useStore: (select: (s: unknown) => unknown) => select({ assistant: { main: "main", conversations: [{ session_id: "side", state: "working" }, seen.main].filter(Boolean) } }),
}));
vi.mock("../assistant/use-main-waiting", () => ({
  useMainWaiting: () => {
    if (seen.fail) throw new Error("no feed");
    return { count: seen.waiting };
  },
}));
vi.mock("../../lib/current-assistant", () => ({ useScopedCounts: () => ({ badge: seen.badge }) }));
vi.mock("../../lib/viewport", async (original) => ({ ...await original<typeof import("../../lib/viewport")>(), useMedia: () => seen.reduced }));

const { XiumiPet } = await import("./XiumiPet");
const { XiumiPetRow } = await import("./XiumiPetRow");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let boxes: Map<Element, DOMRect>;
let away = false;
let observers: { run: () => void; on: Set<Element> }[];

const place = (el: Element, x: number, y: number, width: number, height: number) => boxes.set(el, new DOMRect(x, y, width, height));
const cat = () => host.querySelector<HTMLElement>(".xiumi-cat");
const pet = () => host.querySelector<HTMLAnchorElement>("a.xiumi-pet");
const draw = () => act(async () => root.render(<XiumiPet />));
async function hub(change: Partial<typeof seen>) {
  Object.assign(seen, change);
  await draw();
}
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(50); });
/** What a browser does for a size that changed: only those that observe the element hear of it. */
async function resize(el: Element, x: number, y: number, width: number, height: number) {
  place(el, x, y, width, height);
  await act(async () => observers.filter((o) => o.on.has(el)).forEach((o) => o.run()));
  await settle();
}

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(seen, { main: { session_id: "main", state: "idle" }, waiting: 0, badge: 0, reduced: false, fail: false });
  localStorage.clear();
  setXiumiPetShown(true);
  boxes = new Map();
  observers = [];
  vi.stubGlobal("ResizeObserver", class {
    me: { run: () => void; on: Set<Element> };
    constructor(run: () => void) { observers.push(this.me = { run, on: new Set() }); }
    observe(el: Element) { this.me.on.add(el); }
    unobserve(el: Element) { this.me.on.delete(el); }
    disconnect() { this.me.on.clear(); }
  });
  vi.spyOn(document, "hidden", "get").mockImplementation(() => away);
  away = false;
  vi.spyOn(Math, "random").mockImplementation(dice(7)); // the same acts in every run
  // jsdom lays nothing out: a text is where its element was placed
  Range.prototype.getClientRects = function (this: Range) {
    const el = this.startContainer.parentElement;
    return (el && boxes.has(el) ? [boxes.get(el)!] : []) as unknown as DOMRectList;
  };
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return boxes.get(this) ?? new DOMRect();
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

interface Look { title?: number; buttons?: number }
/** The pet in a page 1000 px wide, 200 px from the window's edge, with a header along its top: a title and buttons at its
 *  two ends, that wide. React clears its container, so the header goes in after. */
async function shown({ title = 120, buttons = 160 }: Look = {}) {
  await draw();
  const page = host;
  await resize(page, 200, 0, 1000, 800);
  const bar = document.createElement("header");
  const name = bar.appendChild(document.createElement("h1"));
  name.textContent = "Persona";
  const button = bar.appendChild(document.createElement("button"));
  place(bar, 200, 0, 1000, 56);
  place(name, 216, 16, title, 24);
  place(button, 1184 - buttons, 12, buttons, 32);
  page.appendChild(bar);
  await settle();
  return { page, bar, name, button };
}
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
/** Where the cat stands, px from the page's left edge. */
const at = () => Number(/translateX\((.+)px\)/.exec(pet()!.style.transform)![1]);
const stage = () => host.querySelector<HTMLElement>(".xiumi-stage");
const dot = () => host.querySelector(".xiumi-dot");
const PLAYS = ["idle", "walk", "groom", "crouch", "pounce", "reach", "nap", "sleep", "stretch"];
/** The poses it takes in `ms`, looking every 100 ms. */
async function watch(ms: number, each: () => void = () => {}) {
  const poses = new Set<string>();
  for (let t = 0; t < ms; t += 100) {
    poses.add(cat()!.dataset.pose!);
    each();
    await pass(100);
  }
  return poses;
}

describe("what the pet is about", () => {
  it("plays, works through a turn, stretches after it and plays again", async () => {
    await shown();
    expect(cat()?.dataset.pose).toBe("idle");
    await hub({ main: { session_id: "main", state: "working" } });
    expect(cat()?.dataset.pose).toBe("work");
    await hub({ main: { session_id: "main", state: "idle" } });
    expect(cat()?.dataset.pose).toBe("stretch");
    await pass(STRETCH_MS - 100);
    expect(cat()?.dataset.pose).toBe("stretch");
    await pass(100);
    expect(cat()?.dataset.pose).toBe("idle");
  });

  it("looks at the user for something new, then plays on with a dot beside it", async () => {
    await shown();
    await pass(SETTLE_MS);
    await hub({ waiting: 1 });
    expect(cat()?.dataset.pose).toBe("sit");
    expect(pet()?.getAttribute("aria-label")).toBe(t("xiumi-pet.sit"));
    expect(dot()).toBeNull();
    await pass(LOOK_MS - 100);
    expect(cat()?.dataset.pose).toBe("sit");
    await pass(100);
    expect(cat()?.dataset.pose).toBe("idle");
    expect(dot()).not.toBeNull();
    expect(pet()?.getAttribute("aria-label")).toBe(t("xiumi-pet.wait"));
    expect(await watch(120_000)).not.toContain("sit");
    await hub({ badge: 2 });
    expect(cat()?.dataset.pose).toBe("sit");
    await hub({ badge: 0, waiting: 0 });
    expect(cat()?.dataset.pose).toBe("idle");
    expect(dot()).toBeNull();
  });

  it("does not take what already waited when the page opened for something new", async () => {
    await shown();
    await hub({ waiting: 3 });
    expect(cat()?.dataset.pose).toBe("idle");
    expect(dot()).not.toBeNull();
    await pass(SETTLE_MS);
    await hub({ waiting: 2 });
    expect(cat()?.dataset.pose).not.toBe("sit");
  });

  it("goes from working straight to looking when the turn stopped to ask", async () => {
    await shown();
    await pass(SETTLE_MS);
    await hub({ main: { session_id: "main", state: "working" } });
    await hub({ main: { session_id: "main", state: "needs_you" } });
    expect(cat()?.dataset.pose).toBe("sit");
  });

  it("keeps its look for after the turn and for when the page is seen", async () => {
    await shown();
    await pass(SETTLE_MS);
    away = true;
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    await hub({ main: { session_id: "main", state: "working" }, waiting: 1 });
    expect(cat()?.dataset.pose).toBe("work");
    await pass(LOOK_MS * 2);
    await hub({ main: { session_id: "main", state: "idle", turn_error: "x" } as Partial<Session> });
    await pass(LOOK_MS * 2);
    expect(cat()?.dataset.pose).toBe("sit");
    away = false;
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    await pass(LOOK_MS - 100);
    expect(cat()?.dataset.pose).toBe("sit");
    await pass(100);
    expect(cat()?.dataset.pose).toBe("idle");
  });

  it("wakes again when the next turn starts inside the stretch", async () => {
    await shown();
    await hub({ main: { session_id: "main", state: "working" } });
    await hub({ main: { session_id: "main", state: "idle" } });
    await hub({ main: { session_id: "main", state: "working" } });
    expect(cat()?.dataset.pose).toBe("work");
    await pass(STRETCH_MS);
    expect(cat()?.dataset.pose).toBe("work");
  });

  it.each([
    ["failed", { state: "idle", turn_error: "model error" }],
    ["was stopped", { state: "idle", turn_error: "stopped", turn_error_kind: "stopped" }],
    ["lost its computer", { state: "offline" }],
  ])("does not stretch for a turn that %s", async (_, end) => {
    await shown();
    await hub({ main: { session_id: "main", state: "working" } });
    await hub({ main: { session_id: "main", ...end } as Partial<Session> });
    expect(cat()?.dataset.pose).toBe("idle");
  });

  it("stretches for a reply that leaves background work running", async () => {
    await shown();
    await hub({ main: { session_id: "main", state: "working" } });
    await hub({ main: { session_id: "main", state: "working", background_working: true, background_waiting: true } });
    expect(cat()?.dataset.pose).toBe("stretch");
  });

  it("does not take a reply that only waits on background work for one being written", async () => {
    await shown();
    await hub({ main: { session_id: "main", state: "working", background_waiting: true } });
    expect(cat()?.dataset.pose).toBe("idle");
  });
});

describe("the pet at play", () => {
  /** Its range in the page of `shown()`: 10 px clear of the title's end and of the first button. */
  const LEFT = 146;
  const RIGHT = 814;

  it("walks about, washes and plays with its toys, and never leaves the free space", async () => {
    await shown();
    const places = new Set<number>();
    const toys = { ball: 0, wand: 0 };
    const poses = await watch(400_000, () => {
      places.add(at());
      expect(at()).toBeGreaterThanOrEqual(LEFT);
      expect(at() + CAT).toBeLessThanOrEqual(RIGHT);
      const ball = host.querySelector<HTMLElement>(".xiumi-ball");
      if (ball) {
        toys.ball++;
        const x = Number(/translateX\((.+)px\)/.exec(ball.style.transform)![1]);
        expect(x).toBeGreaterThanOrEqual(LEFT);
        expect(x + 10).toBeLessThanOrEqual(RIGHT);
      }
      if (host.querySelector(".xiumi-wand")) toys.wand++;
    });
    expect([...poses].sort()).toEqual([...PLAYS].sort());
    expect(places.size).toBeGreaterThan(5);
    expect(toys.ball).toBeGreaterThan(0);
    expect(toys.wand).toBeGreaterThan(0);
  });

  it("looks where it walks", async () => {
    await shown();
    let was = at();
    let walks = 0;
    await watch(200_000, () => {
      if (cat()!.dataset.pose === "walk" && at() !== was) {
        walks++;
        expect(host.querySelector<HTMLElement>(".xiumi-turn")!.dataset.face).toBe(at() < was ? "left" : "right");
      }
      was = at();
    });
    expect(walks).toBeGreaterThan(2);
  });

  it("stops where it is when a turn starts in the middle of a walk", async () => {
    await shown();
    while (cat()!.dataset.pose !== "walk") await pass(100);
    const from = at(); // where it is going to
    await pass(300);
    await hub({ main: { session_id: "main", state: "working" } });
    expect(cat()?.dataset.pose).toBe("work");
    expect(at()).not.toBe(from);
    expect(pet()!.style.transition).toBe("none");
  });

  it("still leads to the main chat while it walks", async () => {
    await shown();
    while (cat()!.dataset.pose !== "walk") await pass(100);
    history.replaceState(null, "", "/inbox");
    await act(async () => pet()!.click());
    expect(location.pathname).toBe("/");
  });

  it("is put back inside when the title grows into where it stands", async () => {
    const { name } = await shown();
    await hub({ main: { session_id: "main", state: "working" } });
    place(name, 216, 16, 560, 24);
    name.textContent = "A much longer title";
    await settle();
    expect(at()).toBeGreaterThanOrEqual(586);
    expect(at() + CAT).toBeLessThanOrEqual(RIGHT);
  });

  it("stays in the corner, off the buttons, when the free space is too narrow", async () => {
    const { bar, name } = await shown({ title: 700 });
    expect(bar.getAttribute("data-pet-shelf")).toBe("corner");
    expect(at()).toBe(1000 - 12 - CAT);
    const poses = await watch(400_000, () => expect(at()).toBe(1000 - 12 - CAT));
    expect(poses).not.toContain("walk");
    expect(poses).toContain("groom");
    place(name, 216, 16, 120, 24);
    name.textContent = "Persona";
    await settle();
    expect(bar.getAttribute("data-pet-shelf")).toBe("roam");
  });

  it("does nothing while the page is in the background", async () => {
    await shown();
    away = true;
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(host.querySelector(".xiumi-stage")?.hasAttribute("data-paused")).toBe(true);
    const before = at();
    expect(await watch(60_000)).toEqual(new Set(["idle"]));
    expect(at()).toBe(before);
    expect(vi.getTimerCount()).toBe(0);
    away = false;
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(host.querySelector(".xiumi-stage")?.hasAttribute("data-paused")).toBe(false);
    expect((await watch(60_000)).size).toBeGreaterThan(1);
  });

  it("only changes its pose, where it is, with reduced motion", async () => {
    seen.reduced = true;
    await shown();
    const before = at();
    const poses = await watch(200_000, () => {
      expect(at()).toBe(before);
      expect(cat()?.hasAttribute("data-still")).toBe(true);
    });
    expect(poses).toEqual(new Set(["idle", "groom", "nap", "sleep"]));
  });
});

describe("the pet on the page", () => {
  it("names what it shows and leads to the main chat", async () => {
    await shown();
    expect(pet()?.getAttribute("aria-label")).toBe(t("xiumi-pet.play"));
    expect(pet()?.getAttribute("href")).toBe("/persona");
    history.replaceState(null, "", "/inbox");
    await act(async () => pet()!.click());
    expect(location.pathname).toBe("/");
  });

  it("keeps the end of a full header free, and gives it back", async () => {
    const { bar } = await shown({ title: 700 });
    expect(bar.getAttribute("data-pet-shelf")).toBe("corner");
    expect(stage()?.style.height).toBe("56px");
    await act(async () => setXiumiPetShown(false));
    expect(pet()).toBeNull();
    expect(bar.hasAttribute("data-pet-shelf")).toBe(false);
  });

  it("moves to the header of a pane opened at the right", async () => {
    const { page, bar } = await shown();
    const pane = page.appendChild(document.createElement("header"));
    place(pane, 700, 0, 500, 44);
    await resize(bar, 200, 0, 500, 56);
    expect(bar.hasAttribute("data-pet-shelf")).toBe(false);
    expect(pane.hasAttribute("data-pet-shelf")).toBe(true);
    expect(stage()?.style.height).toBe("44px");
  });

  it.each([
    ["the page is narrow", async (page: Element, bar: Element) => { place(bar, 0, 0, 600, 56); await resize(page, 0, 0, 600, 800); }],
    ["its header does not reach the corner", (_: Element, bar: Element) => resize(bar, 224, 24, 700, 56)],
    ["the header in the corner is a narrow pane's", (_: Element, bar: Element) => resize(bar, 840, 0, 360, 56)],
    ["the top is a tall title block", (_: Element, bar: Element) => resize(bar, 200, 0, 1000, 140)],
    ["the header is gone", async (_: Element, bar: Element) => bar.remove()],
  ])("shows none when %s", async (_, change) => {
    const { page, bar } = await shown();
    expect(pet()).not.toBeNull();
    await change(page, bar);
    await settle();
    expect(pet()).toBeNull();
  });

  it("sits on the page in front, not on one kept behind it", async () => {
    const { page, bar: first } = await shown();
    const second = page.appendChild(document.createElement("header"));
    place(second, 200, 0, 1000, 44);
    const swap = async (front: HTMLElement, back: HTMLElement) => {
      back.style.visibility = "hidden";
      back.setAttribute("inert", "");
      front.style.visibility = "";
      front.removeAttribute("inert");
      await settle();
    };
    await swap(second, first);
    expect([first, second].map((h) => h.hasAttribute("data-pet-shelf"))).toEqual([false, true]);
    await swap(first, second);
    expect([first, second].map((h) => h.hasAttribute("data-pet-shelf"))).toEqual([true, false]);
  });

  it("measures nothing for a reply being written, with a header or on a narrow page", async () => {
    const { page, bar } = await shown();
    const measured = vi.mocked(Element.prototype.getBoundingClientRect);
    const write = async () => {
      measured.mockClear();
      page.appendChild(document.createElement("p"));
      await settle();
      return measured.mock.calls.length;
    };
    expect(await write()).toBe(0);
    place(bar, 0, 0, 600, 56);
    await resize(page, 0, 0, 600, 800);
    expect(await write()).toBe(0);
  });

  it("takes only itself down when it fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { bar } = await shown();
    await hub({ fail: true });
    expect(pet()).toBeNull();
    expect(bar.isConnected).toBe(true);
  });
});

describe("the setting", () => {
  it("turns the cat off and on, with a still cat in its row while on", async () => {
    await act(async () => root.render(<XiumiPetRow />));
    const toggle = () => host.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    expect(cat()?.hasAttribute("data-still")).toBe(true);
    await act(async () => toggle().click());
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    expect(localStorage.getItem("persona.xiumi-pet")).toBe("off");
    expect(cat()).toBeNull();
    await act(async () => toggle().click());
    expect(cat()).not.toBeNull();
  });
});
