import { describe, expect, it } from "vitest";
import { awakeFor, BALL, CAT, clampCat, fits, nextAct, stillSteps, type Act, type Mind, type PetRange, type Place } from "./pet-play";
import { dice } from "../../test/seeded-random";

const start = (range: PetRange): Place => ({ x: range.right - CAT, face: "left" });

/** `acts` acts in a row from the right end of `range`. */
function live(range: PetRange, seed: number, acts = 200) {
  const random = dice(seed);
  let at = start(range);
  let mind: Mind = { awake: awakeFor(random) };
  return Array.from({ length: acts }, () => {
    const from = at;
    const next = nextAct(mind, at, range, random);
    mind = next.mind;
    const end = next.steps[next.steps.length - 1];
    at = { x: end.x, face: end.face };
    return { from, act: next.mind.last, steps: next.steps };
  });
}

describe.each([
  ["a wide header", { left: 150, right: 1200, roams: true }],
  ["the narrowest it walks in", { left: 300, right: 460, roams: true }],
  ["the corner", { left: 936, right: 988, roams: false }],
])("in %s", (_, range) => {
  it.each([1, 2, 3, 4, 5])("keeps the cat and its ball inside (%i)", (seed) => {
    for (const { from, steps } of live(range, seed)) {
      let x = from.x;
      for (const step of steps) {
        expect(step.x).toBeGreaterThanOrEqual(range.left);
        expect(step.x + CAT).toBeLessThanOrEqual(range.right);
        expect(fits(range, step)).toBe(true);
        if (step.ball) {
          expect(step.ball.x).toBeGreaterThanOrEqual(range.left);
          expect(step.ball.x + BALL).toBeLessThanOrEqual(range.right);
        }
        // it only moves where it says so, is there before the step ends, and walks the way it looks
        if (step.x !== x) expect(step.move).toBeGreaterThan(0);
        expect(step.move).toBeLessThanOrEqual(step.ms);
        if (step.pose === "walk" && step.x !== x) expect(step.face).toBe(step.x < x ? "left" : "right");
        x = step.x;
      }
    }
  });
});

it("naps after a while, sleeps after the nap, and never does one thing twice in a row", () => {
  let last: Act | undefined;
  let since = 0;
  for (const { act, steps } of live({ left: 0, right: 600, roams: true }, 11)) {
    if (act === undefined) {
      expect(steps.map((step) => step.pose)).toEqual(["nap", "sleep", "stretch"]);
      expect(since).toBeGreaterThanOrEqual(7);
      since = 0;
    } else {
      expect(act).not.toBe(last);
      since++;
      expect(since).toBeLessThanOrEqual(10);
    }
    last = act;
  }
});

it("goes nowhere without room or under reduced motion", () => {
  const corner = { left: 936, right: 988, roams: false };
  for (const { act, steps } of live(corner, 3)) {
    expect(act).not.toBe("walk");
    expect(new Set(steps.map((step) => step.x))).toEqual(new Set([936]));
  }
  expect(stillSteps({ x: 400, face: "right" }).every((step) => step.x === 400 && step.move === 0 && !step.ball)).toBe(true);
});

it("knows a step planned for a header that has changed since", () => {
  const range = { left: 100, right: 400, roams: true };
  expect(fits(range, { x: 348 })).toBe(true);
  expect(fits(range, { x: 349 })).toBe(false);
  expect(fits(range, { x: 200, ball: { x: 391, spin: 0 } })).toBe(false);
  expect([clampCat(range, 20), clampCat(range, 900)]).toEqual([100, 348]);
});
