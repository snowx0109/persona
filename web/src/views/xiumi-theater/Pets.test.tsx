// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { PETS, setXiumiPetShown, togglePet } from "../../lib/xiumi-pet";
import { onGround } from "../../test/loft-ground";
import { dice } from "../../test/seeded-random";
import { LAYER } from "./floor";

const seen = vi.hoisted(() => ({ still: false }));
vi.mock("../../lib/viewport", async (original) => ({ ...await original<typeof import("../../lib/viewport")>(), useMedia: () => seen.still }));
vi.mock("../xiumi/use-pet-mood", async (original) => ({ ...await original<typeof import("../xiumi/use-pet-mood")>(), usePetMood: () => ({ mood: "play" }) }));

const { Pets } = await import("./Pets");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let moves: { of: Element; frames: Keyframe[]; ended: boolean }[];
const noon = () => new Date(2031, 4, 14, 12);

const draw = (paused = false) => act(() => root.render(<Pets width={288} picture="" paused={paused} now={noon} />));
const pass = (ms: number, look = () => {}) => {
  const end = performance.now() + ms;
  const alarm = window.setTimeout(() => {}, ms);
  while (performance.now() < end) {
    act(() => { vi.advanceTimersToNextTimer(); });
    look();
  }
  window.clearTimeout(alarm);
};
const pets = () => [...host.querySelectorAll<HTMLElement>(".xth-pet")];
/** A transform's place, in % of the picture. */
const at = (transform: string) => {
  const [x, y] = transform.match(/translate\((-?[\d.]+)px, (-?[\d.]+)px\)/)!.slice(1).map(Number);
  return { x: (x / LAYER.width) * 100, y: (y / LAYER.height) * 100 };
};
const places = () => pets().map((pet) => pet.style.transform);

beforeEach(async () => {
  await initI18n("en");
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockImplementation(dice(11));
  localStorage.clear();
  window.dispatchEvent(new StorageEvent("storage", { key: null }));
  setXiumiPetShown(true);
  seen.still = false;
  moves = [];
  Element.prototype.animate = function (this: Element, frames: Keyframe[]) {
    const move = { of: this, frames, ended: false };
    moves.push(move);
    return { cancel: () => { move.ended = true; } } as Animation;
  } as unknown as Element["animate"];
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  vi.advanceTimersByTime(1); // the storage's own events
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  expect(vi.getTimerCount()).toBe(0);
  vi.restoreAllMocks();
  vi.useRealTimers();
  delete (Element.prototype as Partial<Element>).animate;
});

describe("moving", () => {
  it("never sets a paw beside the house, in half an hour of walks, visits and stairs", () => {
    draw();
    let together = 0;
    for (let minute = 0; minute < 30; minute++) {
      pass(60_000, () => { if (host.querySelector('.xth-over, [data-pose="greet"], [data-pose="tap"]')) together++; });
      for (const { frames } of moves.splice(0)) for (const { transform } of frames) if (transform) expect(onGround(at(String(transform)))).toBe(true);
      for (const place of places()) expect(onGround(at(place))).toBe(true);
    }
    expect(together).toBeGreaterThan(0);
  });

  it.each([["the page or a dialog hides them", true], ["motion is reduced", false]])("ends at once, where it is, when %s", (_, paused) => {
    draw();
    const under = () => moves.filter(({ of, ended }) => !ended && of.matches(".xth-pet"));
    for (let i = 0; i < 400 && !under().length; i++) pass(250);
    expect(under().length).toBeGreaterThan(0);
    moves = moves.filter(({ ended }) => !ended);
    const [before, asked] = [moves, moves.length];
    seen.still = !paused;
    draw(paused);
    expect(before.every(({ ended }) => ended)).toBe(true);
    expect(moves).toHaveLength(asked);
  });

  it.each([["hidden", true], ["with reduced motion", false]])("puts them in their new places without a step while %s", (_, paused) => {
    seen.still = !paused;
    draw(paused);
    const before = places();
    for (const pet of ["naixi", "guaiguai", "guaiguai", "xiumi", "naixi"] as const) act(() => togglePet(pet));
    expect(pets()).toHaveLength(3);
    expect(places().some((place) => !before.includes(place))).toBe(true);
    for (const place of places()) expect(onGround(at(place))).toBe(true);
    pass(5000);
    expect(moves).toEqual([]);
  });
});

it("are named pictures, and nothing the keyboard goes to", () => {
  draw(true);
  expect(pets()).toHaveLength(PETS.length);
  expect(host.querySelectorAll('[role="img"][aria-label]')).toHaveLength(PETS.length);
  expect(host.querySelector("button, a, [tabindex]")).toBeNull();
});
