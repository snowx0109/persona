// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "../../i18n";
import type { Session } from "../../lib/types";
import { setXiumiPetShown, STRETCH_MS } from "../../lib/xiumi-pet";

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
let resized: (() => void)[];

const place = (el: Element, x: number, y: number, width: number, height: number) => boxes.set(el, new DOMRect(x, y, width, height));
const cat = () => host.querySelector<HTMLElement>(".xiumi-cat");
const pet = () => host.querySelector<HTMLAnchorElement>("a.xiumi-pet");
const draw = () => act(async () => root.render(<XiumiPet />));
async function hub(change: Partial<typeof seen>) {
  Object.assign(seen, change);
  await draw();
}
const settle = () => act(async () => {
  resized.forEach((run) => run());
  await vi.advanceTimersByTimeAsync(50);
});

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(seen, { main: { session_id: "main", state: "idle" }, waiting: 0, badge: 0, reduced: false, fail: false });
  localStorage.clear();
  setXiumiPetShown(true);
  boxes = new Map();
  resized = [];
  vi.stubGlobal("ResizeObserver", class {
    constructor(run: () => void) { resized.push(run); }
    observe() {}
    unobserve() {}
    disconnect() {}
  });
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

/** The pet in a page 1000 px wide with a header along its top. React clears its container, so the header goes in after. */
async function shown() {
  await draw();
  const page = host;
  place(page, 200, 0, 1000, 800);
  const bar = page.appendChild(document.createElement("header"));
  place(bar, 200, 0, 1000, 56);
  await settle();
  return { page, bar };
}

describe("the pet's pose", () => {
  it("sleeps, wakes for a turn, stretches after it and sleeps again", async () => {
    await shown();
    expect(cat()?.dataset.pose).toBe("sleep");
    await hub({ main: { session_id: "main", state: "working" } });
    expect(cat()?.dataset.pose).toBe("work");
    await hub({ main: { session_id: "main", state: "idle" } });
    expect(cat()?.dataset.pose).toBe("stretch");
    await act(async () => { await vi.advanceTimersByTimeAsync(STRETCH_MS - 100); });
    expect(cat()?.dataset.pose).toBe("stretch");
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(cat()?.dataset.pose).toBe("sleep");
  });

  it("sits up for what waits in the main chat or on an agent", async () => {
    await shown();
    await hub({ waiting: 1 });
    expect(cat()?.dataset.pose).toBe("sit");
    await hub({ waiting: 0 });
    expect(cat()?.dataset.pose).toBe("sleep");
    await hub({ badge: 2 });
    expect(cat()?.dataset.pose).toBe("sit");
  });

  it("goes from working straight to sitting when the turn stopped to ask", async () => {
    await shown();
    await hub({ main: { session_id: "main", state: "working" } });
    await hub({ main: { session_id: "main", state: "needs_you" } });
    expect(cat()?.dataset.pose).toBe("sit");
  });

  it("wakes again when the next turn starts inside the stretch", async () => {
    await shown();
    await hub({ main: { session_id: "main", state: "working" } });
    await hub({ main: { session_id: "main", state: "idle" } });
    await hub({ main: { session_id: "main", state: "working" } });
    expect(cat()?.dataset.pose).toBe("work");
    await act(async () => { await vi.advanceTimersByTimeAsync(STRETCH_MS); });
    expect(cat()?.dataset.pose).toBe("work");
  });

  it("does not take a reply that only waits on background work for one being written", async () => {
    await shown();
    await hub({ main: { session_id: "main", state: "working", background_waiting: true } });
    expect(cat()?.dataset.pose).toBe("sleep");
  });
});

describe("the pet on the page", () => {
  it("names what it shows and leads to the main chat", async () => {
    await shown();
    expect(pet()?.getAttribute("aria-label")).toBe(t("xiumi-pet.sleep"));
    expect(pet()?.getAttribute("href")).toBe("/persona");
    history.replaceState(null, "", "/inbox");
    await act(async () => pet()!.click());
    expect(location.pathname).toBe("/");
  });

  it("holds still with reduced motion, in the same pose", async () => {
    await shown();
    expect(cat()?.hasAttribute("data-still")).toBe(false);
    await hub({ reduced: true, waiting: 1 });
    expect(cat()?.dataset.pose).toBe("sit");
    expect(cat()?.hasAttribute("data-still")).toBe(true);
  });

  it("keeps the end of its header free, and gives it back", async () => {
    const { bar } = await shown();
    expect(bar.hasAttribute("data-pet-shelf")).toBe(true);
    expect(pet()?.style.height).toBe("56px");
    await act(async () => setXiumiPetShown(false));
    expect(pet()).toBeNull();
    expect(bar.hasAttribute("data-pet-shelf")).toBe(false);
  });

  it("moves to the header of a pane opened at the right", async () => {
    const { page, bar } = await shown();
    const pane = page.appendChild(document.createElement("header"));
    place(bar, 200, 0, 600, 56);
    place(pane, 800, 0, 400, 44);
    await settle();
    expect(bar.hasAttribute("data-pet-shelf")).toBe(false);
    expect(pane.hasAttribute("data-pet-shelf")).toBe(true);
    expect(pet()?.style.height).toBe("44px");
  });

  it.each([
    ["the page is narrow", (page: Element, bar: Element) => { place(page, 0, 0, 600, 800); place(bar, 0, 0, 600, 56); }],
    ["its header does not reach the corner", (_: Element, bar: Element) => place(bar, 224, 24, 700, 56)],
    ["the top is a tall title block", (_: Element, bar: Element) => place(bar, 200, 0, 1000, 140)],
    ["the header is gone", (_: Element, bar: Element) => bar.remove()],
  ])("shows none when %s", async (_, change) => {
    const { page, bar } = await shown();
    expect(pet()).not.toBeNull();
    change(page, bar);
    await settle();
    expect(pet()).toBeNull();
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
