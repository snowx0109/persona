// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "../../i18n";
import type { Session } from "../../lib/types";
import { chosenPets, LOOK_MS, PETS, SETTLE_MS, setXiumiPetInHeader, setXiumiPetShown, STRETCH_MS, XIUMI_PETS_KEY, type PetId } from "../../lib/xiumi-pet";
import { BALL, LANE_GAP, lanes, PET } from "./pet-play";
import { FIRST_MS } from "./use-pet-director";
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
const cat = () => host.querySelector<HTMLElement>(".xiumi-figure");
const pet = () => host.querySelector<HTMLAnchorElement>("a.xiumi-pet");
const says = (pet: PetId, doing: string) => t(`xiumi-pet.${doing}`, { name: t(`xiumi-pet.name_${pet}`) });
/** Only these pets are chosen, as another tab would have it. */
const choose = (...pets: PetId[]) => {
  localStorage.setItem(XIUMI_PETS_KEY, JSON.stringify(pets));
  window.dispatchEvent(new StorageEvent("storage", { key: XIUMI_PETS_KEY }));
};
/** The hour they live by; their nights are told of in pet-hours.test.tsx. */
let hour = 10;
const now = () => new Date(new Date(2031, 4, 14, hour).getTime() + performance.now());
const draw = () => act(async () => root.render(<XiumiPet now={now} />));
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
  setXiumiPetInHeader(true);
  choose("xiumi"); // one cat with the whole header to itself; several share it below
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
  hour = 10;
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
    expect(pet()?.getAttribute("aria-label")).toBe(says("xiumi", "sit"));
    expect(dot()).toBeNull();
    await pass(LOOK_MS - 100);
    expect(cat()?.dataset.pose).toBe("sit");
    await pass(100);
    expect(cat()?.dataset.pose).toBe("idle");
    expect(dot()).not.toBeNull();
    expect(pet()?.getAttribute("aria-label")).toBe(says("xiumi", "wait"));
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
      expect(at() + PET).toBeLessThanOrEqual(RIGHT);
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
    expect(at() + PET).toBeLessThanOrEqual(RIGHT);
  });

  it("stays in the corner, off the buttons, when the free space is too narrow", async () => {
    const { bar, name } = await shown({ title: 700 });
    expect(bar.getAttribute("data-pet-shelf")).toBe("corner");
    expect(at()).toBe(1000 - 12 - PET);
    const poses = await watch(400_000, () => expect(at()).toBe(1000 - 12 - PET));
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

describe("the pet at night", () => {
  beforeEach(() => { hour = 1; });

  it("sleeps, says so and still leads to the main chat", async () => {
    await shown();
    await pass(20_000);
    expect(cat()?.dataset.pose).toBe("sleep");
    expect(pet()?.getAttribute("aria-label")).toBe(says("xiumi", "sleep"));
    history.replaceState(null, "", "/inbox");
    await act(async () => pet()!.click());
    expect(location.pathname).toBe("/");
  });

  it("works through a turn, looks up for something new and sleeps again with a dot beside it", async () => {
    await shown();
    await pass(20_000);
    await hub({ main: { session_id: "main", state: "working" } });
    expect(cat()?.dataset.pose).toBe("work");
    await hub({ main: { session_id: "main", state: "idle" } });
    expect(cat()?.dataset.pose).toBe("stretch");
    await pass(STRETCH_MS);
    await hub({ waiting: 1 });
    expect(cat()?.dataset.pose).toBe("sit");
    await pass(LOOK_MS);
    expect(dot()).not.toBeNull();
    await pass(20_000);
    expect(cat()?.dataset.pose).toBe("sleep");
    expect(dot()).not.toBeNull();
    expect(pet()?.getAttribute("aria-label")).toBe(says("xiumi", "wait"));
  });
});

describe("the pet on the page", () => {
  it("names what it shows and leads to the main chat", async () => {
    await shown();
    expect(pet()?.getAttribute("aria-label")).toBe(says("xiumi", "play"));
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

describe("several pets on one header", () => {
  const all = () => [...host.querySelectorAll<HTMLAnchorElement>("a.xiumi-pet")];
  const pets = () => all().map((a) => a.querySelector<HTMLElement>(".xiumi-figure")!.dataset.pet);
  const poses = () => all().map((a) => a.querySelector<HTMLElement>(".xiumi-figure")!.dataset.pose);
  const x = (el: HTMLElement) => Number(/translateX\((.+)px\)/.exec(el.style.transform)![1]);
  const background = async (value: boolean) => {
    away = value;
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  };
  beforeEach(() => choose(...PETS));

  it.each([
    ["all four", 120, ["xiumi", "guaiguai", "xueli", "naixi"]],
    ["three", 300, ["xiumi", "guaiguai", "xueli"]],
    ["two", 450, ["xiumi", "guaiguai"]],
    ["one", 620, ["xiumi"]],
    ["one in the corner", 700, ["xiumi"]],
  ])("shows %s beside a title %i px wide", async (_, title, shownPets) => {
    await shown({ title });
    expect(pets()).toEqual(shownPets);
  });

  it("gives way and comes back as the title changes, and starts with the first one chosen", async () => {
    choose("xueli", "naixi");
    const { name } = await shown();
    expect(pets()).toEqual(["xueli", "naixi"]);
    place(name, 216, 16, 700, 24);
    name.textContent = "A much longer title";
    await settle();
    expect(pets()).toEqual(["xueli"]);
    place(name, 216, 16, 120, 24);
    name.textContent = "Persona";
    await settle();
    expect(pets()).toEqual(["xueli", "naixi"]);
  });

  it("keeps every pet and its ball off the others and off what is in the header", async () => {
    await shown();
    const seenPoses = PETS.map(() => new Set<string>());
    let together = 0;
    let balls = 0;
    let close = 0;
    for (let ms = 0; ms < 400_000; ms += 200) {
      const taken: [number, number][] = [...host.querySelectorAll<HTMLElement>(".xiumi-stage > *")].map((el) => {
        const ball = el.classList.contains("xiumi-ball");
        if (ball) balls++;
        return [x(el), x(el) + (ball ? BALL : PET)];
      });
      expect(Math.min(...taken.map(([left]) => left))).toBeGreaterThanOrEqual(146);
      expect(Math.max(...taken.map(([, right]) => right))).toBeLessThanOrEqual(814);
      const at = all().map(x);
      const gaps = at.slice(1).map((left, i) => left - at[i] - PET);
      // two that play together come close to each other, a cat that is sniffed at the closest, and nobody else does
      const near = gaps.filter((gap) => gap < LANE_GAP);
      expect(near.length).toBeLessThanOrEqual(1);
      if (near.length) {
        close++;
        expect(near[0]).toBeGreaterThanOrEqual(-8);
      }
      poses().forEach((pose, i) => seenPoses[i].add(pose!));
      if (new Set(poses()).size === 1) together++;
      await pass(200);
    }
    expect(balls).toBeGreaterThan(0);
    expect(close).toBeGreaterThan(0);
    expect(close).toBeLessThan(600); // of 2000 looks: they mostly keep to themselves
    expect(together).toBeLessThan(400); // of 2000 looks: they do not play in step
    seenPoses.forEach((poses, i) => {
      expect(poses).toContain("walk");
      expect(poses).toContain("pounce");
      expect(poses.has("groom") && poses.has("reach")).toBe(i < 2);
      expect(poses.has("wave") && poses.has("chew")).toBe(i >= 2);
    });
  });

  it("gives cats yarn and a feather, and dogs a tennis ball and a bone", async () => {
    await shown();
    const toys = { cat: new Set<string>(), dog: new Set<string>() };
    for (let ms = 0; ms < 400_000; ms += 200) {
      for (const el of host.querySelectorAll<HTMLElement>(".xiumi-ball")) toys[el.dataset.kind as "cat" | "dog"].add(el.querySelector("circle")!.getAttribute("class")!);
      for (const toy of ["wand", "chew"]) {
        const by = host.querySelector(`.xiumi-${toy}`)?.closest<HTMLElement>(".xiumi-figure");
        if (by) toys[by.dataset.kind as "cat" | "dog"].add(toy);
      }
      await pass(200);
    }
    expect(toys.cat).toEqual(new Set(["xiumi-yarn", "wand"]));
    expect(toys.dog).toEqual(new Set(["xiumi-felt", "chew"]));
  });

  it("follows the main chat one after another, and names each of them", async () => {
    await shown();
    await pass(SETTLE_MS);
    await hub({ main: { session_id: "main", state: "working" } });
    expect(poses()[0]).toBe("work");
    expect(poses()[3]).not.toBe("work");
    await pass(1000);
    expect(poses()).toEqual(["work", "work", "work", "work"]);
    expect(all().map((a) => a.getAttribute("aria-label"))).toEqual(PETS.map((pet) => says(pet, "work")));
    expect(all().map((a) => a.title)).toEqual(PETS.map((pet) => says(pet, "work")));
    await hub({ main: { session_id: "main", state: "idle" } });
    expect(poses()).toEqual(["stretch", "work", "work", "work"]);
    await pass(1000);
    expect(poses()).toEqual(["stretch", "stretch", "stretch", "stretch"]);
    for (let ms = 0; ms < STRETCH_MS; ms += 100) await pass(100); // each stretch ends on a render of its own
    expect(poses()).not.toContain("stretch");
    await hub({ waiting: 1 });
    await pass(1000);
    expect(poses()).toEqual(["sit", "sit", "sit", "sit"]);
    expect(all().map((a) => a.title)).toEqual(PETS.map((pet) => says(pet, "sit")));
    await pass(LOOK_MS);
    expect(host.querySelectorAll(".xiumi-dot")).toHaveLength(1);
  });

  it.each([0, 1, 2, 3])("leads to the main chat from each of them (%i)", async (i) => {
    await shown();
    history.replaceState(null, "", "/inbox");
    await act(async () => all()[i].click());
    expect(location.pathname).toBe("/");
  });

  it("leaves no timer behind in the background, with reduced motion or when they are turned off", async () => {
    await shown();
    await pass(30_000);
    await background(true);
    expect(vi.getTimerCount()).toBe(0);
    const before = all().map(x);
    await pass(60_000);
    expect(all().map(x)).toEqual(before);
    await background(false);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    await hub({ main: { session_id: "main", state: "working" } });
    await act(async () => setXiumiPetShown(false));
    expect(all()).toEqual([]);
    const set = vi.spyOn(window, "setTimeout");
    await pass(0); // React's own task that took them down
    expect(vi.getTimerCount()).toBe(0);
    await pass(60_000);
    expect(set).not.toHaveBeenCalled();
  });

  it("holds all of them where they are with reduced motion", async () => {
    seen.reduced = true;
    await shown();
    const before = all().map(x);
    const taken = new Set<string>();
    for (let ms = 0; ms < 200_000; ms += 500) {
      expect(all().map(x)).toEqual(before);
      expect(host.querySelectorAll(".xiumi-figure:not([data-still])")).toHaveLength(0);
      poses().forEach((pose) => taken.add(pose!));
      await pass(500);
    }
    expect(taken).toEqual(new Set(["idle", "groom", "chew", "nap", "sleep"]));
  });
});

describe("pets that play together", () => {
  const all = () => [...host.querySelectorAll<HTMLAnchorElement>("a.xiumi-pet")];
  const figures = () => all().map((a) => a.querySelector<HTMLElement>(".xiumi-figure")!.dataset);
  const poses = () => figures().map(({ pose }) => pose);
  const x = (el: HTMLElement) => Number(/translateX\((.+)px\)/.exec(el.style.transform)![1]);
  const move = (el: HTMLElement) => el.style.transition;
  const gaps = () => all().slice(1).map((el, i) => x(el) - x(all()[i]) - PET);
  /** Looks every 100 ms until `seen` holds. */
  const until = async (seen: () => boolean, ms = 900_000) => {
    for (let t = 0; t < ms; t += 100) {
      if (seen()) return t;
      await pass(100);
    }
    throw new Error("never seen");
  };
  const nose = () => host.querySelector(".xiumi-bubble") !== null;

  it.each([
    [["xiumi", "guaiguai"], ["heart", "yarn", "cuddle"]],
    [["xueli", "naixi"], ["heart", "pass"]],
    [["xiumi", "naixi"], ["heart", "pass", "tap"]],
    [["xiumi", "guaiguai", "xueli"], ["heart", "yarn", "tap"]],
  ] as [PetId[], string[]][])("%s: do what suits them, now and then", async (pets, wanted) => {
    choose(...pets);
    await shown();
    const found = new Set<string>();
    const lines = lanes({ left: 146, right: 814, roams: true }, pets.length).slice(1).map(({ left }) => left - LANE_GAP / 2);
    const side = (ball: HTMLElement) => lines.filter((line) => x(ball) > line).length;
    const sides = new Map<HTMLElement, number>();
    for (let t = 0; t < 3_600_000 && !wanted.every((kind) => found.has(kind)); t += 250) {
      const [now, near] = [poses(), Math.min(...gaps())];
      if (nose()) found.add("heart");
      if (now.includes("tap")) found.add("tap");
      if (near < 0 && now.filter((pose) => pose === "sleep").length === 2) found.add("cuddle");
      for (const ball of host.querySelectorAll<HTMLElement>(".xiumi-ball")) {
        // a ball of its own never leaves a pet's part
        if (side(ball) !== (sides.get(ball) ?? side(ball))) found.add(ball.dataset.kind === "cat" ? "yarn" : "pass");
        sides.set(ball, side(ball));
      }
      await pass(250);
    }
    for (const kind of wanted) expect(found).toContain(kind);
  }, 30_000);

  it("keeps to itself at first and for a while after", async () => {
    choose("xiumi", "guaiguai");
    await shown();
    const starts: number[] = [];
    let was = false;
    for (let t = 0; t < 1_800_000; t += 500) {
      const near = gaps()[0] < LANE_GAP;
      if (near && !was) starts.push(t);
      was = near;
      await pass(500);
    }
    expect(starts[0]).toBeGreaterThan(FIRST_MS[0]);
    expect(starts.length).toBeGreaterThan(5);
    // a duet of two cats lasts, and one can come near twice in it
    expect(starts.length).toBeLessThan(30);
  }, 30_000);

  it("has the dogs lie down near two cats that sleep", async () => {
    choose(...PETS);
    await shown();
    await until(() => gaps()[0] < 0 && poses()[0] === "sleep" && poses()[1] === "sleep" && poses().includes("lie"), 6_000_000);
    const lying = figures().flatMap(({ pose, kind }) => (pose === "lie" ? [kind] : []));
    expect(new Set(lying)).toEqual(new Set(["dog"]));
    expect(host.querySelectorAll('.xiumi-turn[data-face="right"] [data-pose="lie"]')).toHaveLength(0);
  }, 60_000);

  it("breaks off for the main chat, walks home and is at work there", async () => {
    choose("xiumi", "guaiguai");
    await shown();
    await until(nose);
    expect(gaps()).toEqual([0]);
    await hub({ main: { session_id: "main", state: "working" } });
    expect(nose()).toBe(false);
    expect(poses()[0]).toBe("walk");
    expect(move(all()[0])).toMatch(/linear/);
    expect(all()[0].title).toBe(says("xiumi", "work"));
    await pass(1000);
    expect(poses()).toEqual(["work", "work"]);
    expect(gaps()[0]).toBeGreaterThanOrEqual(LANE_GAP);
  });

  it.each([
    ["the title grows a little", 200, 2],
    ["there is room for one", 620, 1],
    ["there is only the corner", 700, 1],
  ])("breaks off when %s, and nobody is left out of its part", async (_, title, left) => {
    choose("xiumi", "guaiguai");
    const { name } = await shown();
    await until(nose);
    place(name, 216, 16, title, 24);
    name.textContent = "Another title";
    await settle();
    expect(nose()).toBe(false);
    expect(all()).toHaveLength(left);
    for (const el of all()) expect(x(el)).toBeGreaterThanOrEqual(title === 700 ? 0 : 16 + title);
    await pass(1000);
    if (left === 2) expect(gaps()[0]).toBeGreaterThanOrEqual(LANE_GAP);
    expect(poses()).not.toContain("greet");
  });

  it("breaks off when one of them is taken away", async () => {
    choose("xiumi", "guaiguai");
    await shown();
    await until(nose);
    await act(async () => choose("guaiguai"));
    expect(all()).toHaveLength(1);
    expect(nose()).toBe(false);
    await pass(1000);
    expect(poses()).toEqual(["idle"]);
  });

  it("leaves no timer behind in the background or when it is turned off, and starts afresh", async () => {
    choose("xiumi", "guaiguai");
    await shown();
    await until(nose);
    away = true;
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(vi.getTimerCount()).toBe(0);
    expect(nose()).toBe(false);
    expect(gaps()[0]).toBeGreaterThanOrEqual(LANE_GAP);
    away = false;
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    await pass(20_000);
    expect(nose()).toBe(false);
    await until(nose);
    await act(async () => setXiumiPetShown(false));
    await pass(0);
    expect(vi.getTimerCount()).toBe(0);
  }, 30_000);

  it("never starts with reduced motion, and ends at once when that is asked for", async () => {
    choose("xiumi", "guaiguai");
    await shown();
    await until(nose);
    await hub({ reduced: true });
    expect(nose()).toBe(false);
    expect(all().map(move)).toEqual(["none", "none"]);
    const before = all().map(x);
    expect(gaps()[0]).toBeGreaterThanOrEqual(LANE_GAP);
    for (let t = 0; t < 400_000; t += 1000) {
      expect(all().map(x)).toEqual(before);
      await pass(1000);
    }
  });
});

it("is on the header only when that is asked for, and leaves when it no longer is", async () => {
  setXiumiPetInHeader(false);
  await shown();
  expect(pet()).toBeNull();
  await act(async () => setXiumiPetInHeader(true));
  expect(pet()).not.toBeNull();
  await act(async () => setXiumiPetInHeader(false));
  expect(pet()).toBeNull();
});

describe("the setting", () => {
  const toggle = () => host.querySelector<HTMLButtonElement>('[role="switch"]')!;
  const choices = () => [...host.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")];
  const click = (el: HTMLElement) => act(async () => { el.focus(); el.click(); });
  beforeEach(async () => {
    choose(...PETS);
    await act(async () => root.render(<XiumiPetRow />));
  });

  it("turns the pets off and on, with each one's face and name while on", async () => {
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    expect(choices().map((b) => b.textContent)).toEqual(PETS.map((pet) => t(`xiumi-pet.name_${pet}`)));
    expect(choices().map((b) => b.querySelector<HTMLElement>(".xiumi-face-icon")?.dataset.pet)).toEqual(PETS);
    await click(toggle());
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    expect(localStorage.getItem("persona.xiumi-pet")).toBe("off");
    expect(choices()).toEqual([]);
    await click(toggle());
    expect(choices()).toHaveLength(4);
  });

  it("keeps them off the page's header until that is asked for", async () => {
    const inHeader = () => host.querySelectorAll<HTMLButtonElement>('[role="switch"]')[1];
    await act(async () => setXiumiPetInHeader(false));
    expect([inHeader().getAttribute("aria-label"), inHeader().getAttribute("aria-checked")]).toEqual([t("xiumi-pet.header"), "false"]);
    await click(inHeader());
    expect([inHeader().getAttribute("aria-checked"), localStorage.getItem("persona.xiumi-pet-header")]).toEqual(["true", "on"]);
    await click(inHeader());
    expect(localStorage.getItem("persona.xiumi-pet-header")).toBeNull();
    await click(toggle());
    expect(inHeader()).toBeUndefined();
    await click(toggle());
  });

  it("takes one away and brings it back", async () => {
    await click(choices()[1]);
    expect(choices().map((b) => b.getAttribute("aria-pressed"))).toEqual(["true", "false", "true", "true"]);
    expect(chosenPets()).toEqual(["xiumi", "xueli", "naixi"]);
    await click(choices()[1]);
    expect(chosenPets()).toEqual(PETS);
  });

  it("turns off with the last one and puts the focus on the switch, which brings that one back", async () => {
    for (const i of [0, 1, 2]) await click(choices()[i]);
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    await click(choices()[3]);
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    expect(document.activeElement).toBe(toggle());
    await click(toggle());
    expect(choices().map((b) => b.getAttribute("aria-pressed"))).toEqual(["false", "false", "false", "true"]);
  });

  it("follows another tab", async () => {
    await act(async () => choose("naixi"));
    expect(choices().map((b) => b.getAttribute("aria-pressed"))).toEqual(["false", "false", "false", "true"]);
  });
});
