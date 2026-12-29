import { describe, expect, it } from "vitest";
import { PET_KIND, PETS, type PetKind, type PetPose } from "../../lib/xiumi-pet";
import { awakeFor, BALL, clampPet, fits, LANE_GAP, LANE_MIN, lanes, nextAct, PET, stillSteps, type Act, type Mind, type PetRange, type Place } from "./pet-play";
import { planDuet, type DuetKind } from "./pet-duets";
import { LOOKS } from "./pet-looks";
import { dice } from "../../test/seeded-random";

const start = (range: PetRange): Place => ({ x: range.right - PET, face: "left" });

/** `acts` acts in a row from the right end of `range`. */
function live(kind: PetKind, range: PetRange, seed: number, acts = 200) {
  const random = dice(seed);
  let at = start(range);
  let mind: Mind = { awake: awakeFor(random) };
  return Array.from({ length: acts }, () => {
    const from = at;
    const next = nextAct(kind, mind, at, range, random);
    mind = next.mind;
    const end = next.steps[next.steps.length - 1];
    at = { x: end.x, face: end.face };
    return { from, act: next.mind.last, steps: next.steps };
  });
}

describe.each(["cat", "dog"] as const)("a %s", (kind) => {
  describe.each([
    ["a wide header", { left: 150, right: 1200, roams: true }],
    ["the narrowest it walks in", { left: 300, right: 460, roams: true }],
    ["the narrowest part of a shared one", { left: 300, right: 300 + LANE_MIN, roams: true }],
    ["the corner", { left: 936, right: 988, roams: false }],
  ])("in %s", (_, range) => {
    it.each([1, 2, 3, 4, 5])("keeps itself and its ball inside (%i)", (seed) => {
      for (const { from, steps } of live(kind, range, seed)) {
        let x = from.x;
        for (const step of steps) {
          expect(step.x).toBeGreaterThanOrEqual(range.left);
          expect(step.x + PET).toBeLessThanOrEqual(range.right);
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
    for (const { act, steps } of live(kind, { left: 0, right: 600, roams: true }, 11)) {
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
    for (const { act, steps } of live(kind, corner, 3)) {
      expect(act).not.toBe("walk");
      expect(act).not.toBe("romp");
      expect(new Set(steps.map((step) => step.x))).toEqual(new Set([936]));
    }
    expect(stillSteps(kind, { x: 400, face: "right" }).every((step) => step.x === 400 && step.move === 0 && !step.ball)).toBe(true);
  });

  it("only takes poses it is drawn in, and all of them", () => {
    const [left, right] = [{ left: 0, right: 200, roams: true }, { left: 212, right: 412, roams: true }].map((lane) => ({ lane, at: start(lane) }));
    const other = kind === "cat" ? "xueli" : "xiumi";
    const own = kind === "cat" ? "xiumi" : "xueli";
    const shared = (["greet", "tease", "cuddle"] as DuetKind[]).filter((duet) => duet !== "cuddle" || kind === "cat")
      .flatMap((duet) => planDuet(duet, { ...left, pet: own }, { ...right, pet: duet === "cuddle" ? "guaiguai" : other }, dice(5)).parts[0]);
    // a dog lies down beside two that sleep (use-pet-director.ts)
    const taken = new Set<PetPose>(["work", "sit", ...(kind === "dog" ? ["lie" as const] : []), ...shared.map((step) => step.pose), ...live(kind, { left: 0, right: 600, roams: true }, 5).flatMap(({ steps }) => steps.map((step) => step.pose))]);
    for (const pet of PETS.filter((pet) => PET_KIND[pet] === kind)) expect(Object.keys(LOOKS[pet].poses).sort()).toEqual([...taken].sort());
    for (const { pose } of stillSteps(kind, { x: 0, face: "left" })) expect(taken).toContain(pose);
  });
});

describe("the parts of a shared header", () => {
  const header = (width: number): PetRange => ({ left: 146, right: 146 + width, roams: true });
  const need = (pets: number) => pets * LANE_MIN + (pets - 1) * LANE_GAP;

  it.each([1, 2, 3, 4])("has room for %i from the width they need", (pets) => {
    expect(lanes(header(need(pets)), 4)).toHaveLength(pets);
    if (pets > 1) expect(lanes(header(need(pets) - 1), 4)).toHaveLength(pets - 1);
  });

  it("shows no more than are chosen, and gives one all there is", () => {
    expect(lanes(header(2000), 3)).toHaveLength(3);
    expect(lanes(header(2000), 1)).toEqual([header(2000)]);
    expect(lanes({ left: 936, right: 988, roams: false }, 4)).toEqual([{ left: 936, right: 988, roams: false }]);
  });

  it.each([276, 421, 564, 667, 1033])("keeps them apart and inside at %i px", (width) => {
    const range = header(width);
    const parts = lanes(range, 4);
    expect(parts[0].left).toBe(range.left);
    expect(parts[parts.length - 1].right).toBeLessThanOrEqual(range.right);
    parts.forEach((part, i) => {
      expect(part.right - part.left).toBeGreaterThanOrEqual(LANE_MIN - 1);
      if (i) expect(part.left - parts[i - 1].right).toBeGreaterThanOrEqual(LANE_GAP);
    });
  });
});

it("knows a step planned for a header that has changed since", () => {
  const range = { left: 100, right: 400, roams: true };
  expect(fits(range, { x: 348 })).toBe(true);
  expect(fits(range, { x: 349 })).toBe(false);
  expect(fits(range, { x: 200, ball: { x: 391, spin: 0 } })).toBe(false);
  expect([clampPet(range, 20), clampPet(range, 900)]).toEqual([100, 348]);
});
