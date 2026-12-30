import { describe, expect, it } from "vitest";
import { PET } from "../xiumi/pet-play";
import manifest from "./assets/manifest.json";
import { along, bends, crossing, DOWN_MOST, HOUSE, LAYER, LOWER, rooms, spot, UPPER } from "./floor";

const HALF = PET / 2;
const TALL = (PET / LAYER.height) * 100; // a pet's height, in % of the picture
/** Every px a pet's middle can be at in this part of the house. */
const places = (left: number, right: number) => Array.from({ length: Math.floor(right - left - PET) + 1 }, (_, i) => left + HALF + i);
/** The least a face can be: about the middle third of a figure's box, in its upper part. */
const HEADS = Object.entries(manifest.slots).map(([slot, { leftPct, topPct, widthPct, heightPct }]) => ({
  slot, left: leftPct + widthPct * 0.35, right: leftPct + widthPct * 0.65, top: topPct, bottom: topPct + heightPct * 0.3,
}));

describe("the way through the house", () => {
  it("stays in the picture, and goes on without a break", () => {
    let last = spot(LOWER.left + HALF);
    for (const s of places(HOUSE.left, HOUSE.right)) {
      const at = spot(s);
      expect(at.x > 0 && at.x < 100 && at.y > 0 && at.y < 100).toBe(true);
      expect(Math.hypot(at.x - last.x, at.y - last.y)).toBeLessThan(1);
      last = at;
    }
  });

  it("has the lead's floor over the desks' floor", () => {
    expect(LOWER.right).toBeLessThan(UPPER.left);
    for (const s of places(LOWER.left, LOWER.right)) expect(spot(s).y).toBeGreaterThan(70);
    for (const s of places(UPPER.left, UPPER.right)) expect(spot(s).y).toBeLessThan(48);
  });

  it.each(HEADS)("keeps pets off the face at $slot", ({ left, right, top, bottom }) => {
    for (const s of places(HOUSE.left, HOUSE.right)) {
      const { x, y, free } = spot(s);
      const covers = x + 3 > left && x - 3 < right && y + free > top && y - free - TALL < bottom;
      // one that is further up the picture than the person is behind it, not in front
      if (covers) expect(y + free).toBeLessThan(bottom + TALL);
    }
  });

  it("names every bend between two places, in the order they are passed", () => {
    const there = bends(HOUSE.left + HALF, HOUSE.right - HALF);
    const back = bends(HOUSE.right - HALF, HOUSE.left + HALF);
    expect(there[0].at).toBe(0);
    expect(there[there.length - 1].at).toBe(1);
    for (const way of [there, back]) for (let i = 1; i < way.length; i++) expect(way[i].at).toBeGreaterThan(way[i - 1].at);
    expect(back.map(({ s }) => s)).toEqual(there.map(({ s }) => s).reverse());
    expect(bends(100, 100)).toEqual([{ s: 100, at: 1 }]);
  });
});

describe("rooms", () => {
  it.each([[1, false], [1, true], [2, false], [2, true], [3, false], [3, true], [4, true]] as const)("gives each of %i pets a part of its own (up: %s)", (count, up) => {
    const parts = rooms(count, up);
    expect(parts).toHaveLength(count);
    parts.forEach((part, i) => {
      expect(part.right - part.left).toBeGreaterThan(PET * 1.5);
      if (i) expect(part.left).toBeGreaterThan(parts[i - 1].right);
    });
    expect(parts.filter((part) => part === UPPER)).toHaveLength(up ? 1 : 0);
  });

  it("has everybody it may hold downstairs", () => {
    expect(rooms(DOWN_MOST, false).every(({ right }) => right <= LOWER.right)).toBe(true);
  });
});

describe("crossing", () => {
  it("is no walk for a pet that is there", () => {
    expect(crossing(LOWER, LOWER.left + 10)).toEqual([]);
  });

  it.each([["up", UPPER, LOWER.left], ["down", LOWER, UPPER.right - PET]] as const)("goes %s the stairs on foot, turning where they turn", (_, room, from) => {
    const steps = crossing(room, from);
    expect(steps.length).toBeGreaterThan(2);
    let x = from;
    for (const step of steps) {
      expect([step.pose, step.move]).toEqual(["walk", step.ms]);
      expect(Math.abs(step.x - x) / step.move).toBeLessThan(0.08); // px a ms: it walks, and is nowhere at once
      expect(step.face).toBe(room === UPPER ? "right" : "left");
      x = step.x;
    }
    expect(x >= room.left && x <= room.right - PET).toBe(true);
  });

  it("looks where the stairs go on the screen", () => {
    const faces = new Set(places(LOWER.right - PET, UPPER.left + PET).map(along));
    expect(faces).toEqual(new Set(["left", "right"]));
  });
});
