import { describe, expect, it } from "vitest";
import { PET_KIND, PETS, type PetId, type PetPose } from "../../lib/xiumi-pet";
import { dice } from "../../test/seeded-random";
import { pickDuet, planDuet, wayHome, type DuetKind, type Rest } from "./pet-duets";
import { LOOKS } from "./pet-looks";
import { BALL, clampPet, LANE_GAP, LANE_MIN, lanes, PET, type PetRange, type Step } from "./pet-play";

/** How far inside its box, in px, the front of any pet is drawn in a pose, at least and with what moves in it: measured in
 *  a browser. A cat that taps reaches out with its paw. */
const FRONT: Partial<Record<PetPose, number>> = { idle: 9.8, wave: 7.3, tap: 6.3, crouch: 1.3, stretch: 1.3 };
const NOSE = 2.8;
/** The same behind it, while it walks and at least: a tail that moves can go a little out of the box. */
const BACK: Record<PetId, [walk: number, least: number]> = { xiumi: [-0.3, -1.3], guaiguai: [4.8, 0.3], xueli: [5, 3], naixi: [6.3, 2.8] };

const KINDS: [DuetKind, PetId, PetId][] = PETS.flatMap((left) => PETS.filter((pet) => pet !== left).flatMap((right) => {
  const cats = [left, right].filter((pet) => PET_KIND[pet] === "cat").length;
  const kinds: DuetKind[] = cats === 2 ? ["greet", "yarn", "cuddle"] : cats === 1 ? ["greet", "pass", "tease"] : ["greet", "pass"];
  return kinds.map((kind): [DuetKind, PetId, PetId] => [kind, left, right]);
}));

const WIDTHS = [2 * LANE_MIN + LANE_GAP, 421, 667, 1033];
const partsOf = (width: number) => lanes({ left: 146, right: 146 + width, roams: true }, 2);

function plan(kind: DuetKind, left: PetId, right: PetId, [a, b]: PetRange[], seed: number) {
  const random = dice(seed);
  const at = (lane: PetRange) => ({ x: Math.round(lane.left + random() * (lane.right - PET - lane.left)), face: "left" as const });
  const [from, to] = [at(a), at(b)];
  return { from: [from.x, to.x], ...planDuet(kind, { pet: left, lane: a, at: from }, { pet: right, lane: b, at: to }, random) };
}

/** Where a pet is and what it does `ms` after it stood at `from`. */
function when(steps: Step[], from: number, ms: number) {
  let x = from;
  for (const step of steps) {
    if (ms < step.ms) {
      const done = step.move ? Math.min(1, ms / step.move) : 1;
      return { x: x + (step.x - x) * done, step };
    }
    ms -= step.ms;
    x = step.x;
  }
  return { x, step: steps[steps.length - 1] };
}

describe.each(KINDS)("%s: %s and %s", (kind, left, right) => {
  it.each(WIDTHS)("stay inside, off each other, and end in their own parts (%i px)", (width) => {
    const ranges = partsOf(width);
    const span = { left: ranges[0].left, right: ranges[1].right, roams: true };
    for (let seed = 1; seed <= 12; seed++) {
      const { from, parts, ms } = plan(kind, left, right, ranges, seed);
      parts.forEach((steps, i) => {
        // both are done together, so nobody stands about after the other has left
        expect(steps.reduce((sum, step) => sum + step.ms, 0)).toBeCloseTo(ms, 5);
        let { [i]: x } = from;
        for (const step of steps) {
          expect(LOOKS[i ? right : left].poses).toHaveProperty(step.pose);
          expect(step.x).toBe(clampPet(span, step.x));
          expect(step.move).toBeLessThanOrEqual(step.ms);
          if (step.x !== x) expect(step.move).toBeGreaterThan(0);
          if (step.pose === "walk") expect([step.x !== x, step.face]).toEqual([true, step.x < x ? "left" : "right"]);
          if (step.ball) {
            expect(step.ball.x).toBeGreaterThanOrEqual(span.left);
            expect(step.ball.x + BALL).toBeLessThanOrEqual(span.right);
          }
          x = step.x;
        }
        expect(x).toBe(clampPet(ranges[i], x));
      });
      for (let at = 0; at < ms; at += 50) {
        const [a, b] = parts.map((steps, i) => when(steps, from[i], at));
        const facing = [a.step.face === "right", b.step.face === "left"];
        const ends = [a, b].map(({ step }, i) => (facing[i] ? FRONT[step.pose] ?? NOSE : BACK[i ? right : left][step.pose === "walk" ? 0 : 1]));
        const between = b.x - (a.x + PET) + ends[0] + ends[1];
        const touches = a.step.pose === "tap" || b.step.pose === "tap";
        if (touches) expect(Math.abs(between)).toBeLessThan(1.5); // the line is on a whole px
        else expect(between).toBeGreaterThanOrEqual(facing[0] && facing[1] ? 3.5 : 2);
      }
    }
  });
});

describe("what they do together", () => {
  const wide = partsOf(667);
  const line = (wide[0].right + wide[1].left) / 2;

  it("greets nose to nose under one heart or note, which shows only then", () => {
    const kinds = new Set<string>();
    for (let seed = 1; seed <= 20; seed++) {
      const { parts: [a, b] } = plan("greet", "xiumi", "guaiguai", wide, seed);
      const [near, far] = [a, b].map((steps) => steps.filter((step) => step.pose === "greet"));
      expect(near.every((step, i) => step.face === "right" && far[i].face === "left" && far[i].x === step.x + PET)).toBe(true);
      const over = [...a, ...b].filter((step) => step.bubble);
      expect(over).toHaveLength(1);
      expect(over[0].pose).toBe("greet");
      expect(Math.abs(over[0].bubble!.x - line)).toBeLessThanOrEqual(1);
      kinds.add(over[0].bubble!.kind);
    }
    expect(kinds).toEqual(new Set(["heart", "note"]));
  });

  it.each([["xueli", "naixi"], ["naixi", "xueli"], ["xiumi", "naixi"], ["xueli", "guaiguai"]] as const)("rolls the ball over the line and back (%s, %s)", (left, right) => {
    for (let seed = 1; seed <= 10; seed++) {
      const { parts } = plan("pass", left, right, wide, seed);
      const owner = parts.findIndex((steps) => steps.some((step) => step.ball));
      expect(PET_KIND[[left, right][owner]]).toBe("dog"); // it is a tennis ball
      expect(parts[1 - owner].some((step) => step.ball)).toBe(false);
      const sides = parts[owner].flatMap((step) => (step.ball ? [Math.sign(step.ball.x + BALL / 2 - line)] : []));
      const crossed = sides.filter((side, i) => i && side !== sides[i - 1]);
      expect(crossed).toHaveLength(2);
      // each runs for it and is pleased with it
      for (const steps of parts) expect(steps.map((step) => step.pose)).toEqual(expect.arrayContaining(["pounce", "walk", "greet"]));
    }
  });

  it("lets two cats take turns at the yarn and run after it", () => {
    for (let seed = 1; seed <= 10; seed++) {
      const { parts } = plan("yarn", "xiumi", "guaiguai", wide, seed);
      expect(parts.map((steps) => steps.filter((step) => step.pose === "pounce").length).sort()).toEqual([1, 2]);
      const over = parts.map((steps, i) => steps.some((step) => step.x !== clampPet(wide[i], step.x)));
      expect(over.filter(Boolean)).toHaveLength(1); // one follows the other into its part
    }
  });

  it.each([["xiumi", "xueli"], ["naixi", "guaiguai"]] as const)("has the cat tap the dog and walk off, and the dog go home (%s, %s)", (left, right) => {
    const { parts } = plan("tease", left, right, wide, 4);
    const cat = PET_KIND[left] === "cat" ? 0 : 1;
    expect(parts[cat].map((step) => step.pose)).toEqual(expect.arrayContaining(["tap", "walk"]));
    expect(parts[cat].every((step) => step.x === clampPet(wide[cat], step.x))).toBe(true);
    const away = parts[cat][parts[cat].length - 1];
    expect(away.face).toBe(cat ? "right" : "left");
    expect(parts[1 - cat].some((step) => step.pose === "greet" && step.x !== clampPet(wide[1 - cat], step.x))).toBe(true);
  });

  it("lays two cats down head to head for nap and sleep alike", () => {
    const { parts: [a, b] } = plan("cuddle", "guaiguai", "xiumi", wide, 9);
    for (const pose of ["nap", "sleep"] as const) {
      const [one, two] = [a, b].map((steps) => steps.find((step) => step.pose === pose)!);
      expect([one.face, two.face, two.x - one.x - PET]).toEqual(["right", "left", -2]);
    }
    expect([a, b].map((steps) => steps[steps.length - 1].pose)).toEqual(["stretch", "stretch"]);
  });
});

describe("who plays with whom", () => {
  const at = (sleepy = false): Rest => ({ x: 0, face: "left", sleepy });
  const many = (pets: PetId[], rests: (Rest | undefined)[], nth: number, last?: DuetKind) => {
    const random = dice(3);
    return Array.from({ length: 300 }, () => pickDuet(pets, rests, nth, last, random));
  };

  it("takes only neighbours that both rest", () => {
    const pets = [...PETS];
    expect(pickDuet(pets, [at(), undefined, at(), undefined], 2, undefined, () => 0)).toBeUndefined();
    expect(pickDuet(pets, [undefined, undefined, undefined, at()], 3, undefined, () => 0)).toBeUndefined();
    expect(pickDuet(["naixi"], [at()], 0, undefined, () => 0)).toBeUndefined();
    expect(new Set(many(pets, [at(), at(), at(), at()], 1).map((found) => found!.left))).toEqual(new Set([0, 1]));
    expect(new Set(many(pets, [at(), at(), undefined, at()], 0).map((found) => found!.left))).toEqual(new Set([0]));
  });

  it("does what suits the two of them, and not the same thing twice in a row", () => {
    const kinds = (pets: PetId[], sleepy: boolean, last?: DuetKind) => new Set(many(pets, [at(sleepy), at()], 0, last).map((found) => found?.kind));
    expect(kinds(["xiumi", "guaiguai"], false)).toEqual(new Set(["greet", "yarn"]));
    expect(kinds(["xiumi", "guaiguai"], true)).toEqual(new Set(["greet", "yarn", "cuddle"]));
    expect(kinds(["xueli", "naixi"], true)).toEqual(new Set(["greet", "pass"]));
    expect(kinds(["xiumi", "naixi"], true)).toEqual(new Set(["greet", "pass", "tease"]));
    expect(kinds(["xueli", "naixi"], false, "pass")).toEqual(new Set(["greet"]));
  });
});

it("knows the way back into its own part", () => {
  const lane = { left: 300, right: 460, roams: true };
  expect(wayHome(lane, 340)).toEqual([]);
  expect(wayHome(lane, 282)).toEqual([{ pose: "walk", face: "right", x: 300, move: 200, ms: 200 }]);
  expect(wayHome(lane, 900)).toEqual([{ pose: "walk", face: "left", x: 408, move: 700, ms: 700 }]);
});
