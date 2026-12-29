// @vitest-environment jsdom
import { act, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PET_KIND, PETS, STRETCH_MS, type PetKind, type PetMood, type PetPose } from "../../lib/xiumi-pet";
import { dice } from "../../test/seeded-random";
import { pickDuet, type DuetKind, type Rest } from "./pet-duets";
import { DAY, hoursOf, type Hours } from "./pet-hours";
import { awakeFor, clampPet, lanes, nextAct, PET, stillSteps, type Act, type Mind, type PetRange, type Place, type Step } from "./pet-play";
import { usePetDirector, type Part } from "./use-pet-director";
import { usePetPlay, type Scene } from "./use-pet-play";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const time = (text: string, day = 14) => {
  const [hour, minute, second = 0] = text.split(":").map(Number);
  return new Date(2031, 4, day, hour, minute, second);
};
const hours = (text: string) => hoursOf(time(text));
const MINUTE = 60_000;
const HEADER: PetRange = { left: 146, right: 814, roams: true };
const CORNER: PetRange = { left: 936, right: 988, roams: false };
const NOISY: Act[] = ["ball", "wand", "bone", "romp"];
const LOUD: PetPose[] = ["crouch", "pounce", "reach", "chew", "wave", "tap", "greet"];

it.each([
  ["00:30", "night"], ["03:00", "night"], ["06:59:59", "night"], ["07:00", "dawn"], ["07:30", "dawn"], ["08:29:59", "dawn"], ["08:30", "day"],
  ["14:00", "day"], ["21:29:59", "day"], ["21:30", "dusk"], ["22:30", "dusk"], ["23:29:59", "dusk"], ["23:30", "night"],
])("at %s it is %s", (text, part) => {
  expect(hours(text).part).toBe(part);
});

it("warms up in the morning and winds down in the evening", () => {
  const play = (...at: string[]) => at.map((text) => hours(text).play);
  expect(play("03:00", "07:00", "07:45", "08:30", "14:00", "21:30", "22:30", "23:30")).toEqual([0, 0, 0.25, 1, 1, 0.5, 0.25, 0]);
});

interface Life {
  steps: Step[];
  acts: Act[];
  /** The part of the time in each pose. */
  share: (...poses: PetPose[]) => number;
  /** The longest it sleeps without a break, in ms. */
  longest: number;
}

/** What a pet does for `ms` if the hour stays the same. */
function live(kind: PetKind, hours: Hours, seed: number, range = HEADER, ms = 12 * 60 * MINUTE): Life {
  const random = dice(seed);
  let at: Place = { x: range.right - PET, face: "left" };
  let mind: Mind = { awake: awakeFor(random) };
  const steps: Step[] = [];
  const acts: Act[] = [];
  for (let sum = 0; sum < ms;) {
    const next = nextAct(kind, mind, at, range, random, hours);
    mind = next.mind;
    if (mind.last) acts.push(mind.last);
    for (const step of next.steps) {
      sum += step.ms;
      steps.push(step);
      at = { x: step.x, face: step.face };
    }
  }
  let [longest, sleep] = [0, 0];
  for (const step of steps) {
    sleep = step.pose === "sleep" ? sleep + step.ms : 0;
    longest = Math.max(longest, sleep);
  }
  const total = steps.reduce((sum, step) => sum + step.ms, 0);
  const share = (...poses: PetPose[]) => steps.filter(({ pose }) => poses.includes(pose)).reduce((sum, step) => sum + step.ms, 0) / total;
  return { steps, acts, share, longest };
}

describe.each([1, 2, 3])("a day of theirs (%i)", (seed) => {
  it.each(["00:30", "03:00"])("a dog sleeps soundly at %s, and at most lifts its head or turns over", (text) => {
    const { steps, share, longest } = live("dog", hours(text), seed);
    expect(share("sleep")).toBeGreaterThan(0.97);
    expect(new Set(steps.map(({ pose }) => pose))).toEqual(new Set(["nap", "sleep", "lie"]));
    expect(new Set(steps.map(({ x }) => x)).size).toBe(1);
    expect(new Set(steps.map(({ face }) => face)).size).toBe(2);
    expect(steps.every(({ ball }) => !ball)).toBe(true);
    expect(longest).toBeGreaterThan(live("cat", hours(text), seed).longest);
  });

  it.each(["00:30", "03:00"])("a cat mostly sleeps at %s, and now and then sits up, washes or takes a few steps", (text) => {
    const { steps, share } = live("cat", hours(text), seed);
    expect(share("sleep")).toBeGreaterThan(0.93);
    expect(share("sleep")).toBeLessThan(live("dog", hours(text), seed).share("sleep"));
    expect(new Set(steps.map(({ pose }) => pose))).toEqual(new Set(["nap", "sleep", "idle", "groom", "walk"]));
    expect(steps.every(({ ball }) => !ball)).toBe(true);
    let x = HEADER.right - PET;
    for (const step of steps) {
      expect(step.x).toBe(clampPet(HEADER, step.x));
      expect(Math.abs(step.x - x)).toBeLessThanOrEqual(90);
      if (step.x !== x) expect([step.pose, Math.round((Math.abs(step.x - x) / step.move) * 1000)]).toEqual(["walk", 24]);
      x = step.x;
    }
  });

  it.each(["cat", "dog"] as const)("a %s stays where it is at night when it has no room", (kind) => {
    const { steps, share } = live(kind, hours("03:00"), seed, CORNER);
    expect(new Set(steps.map(({ x }) => x))).toEqual(new Set([CORNER.left]));
    expect(share("walk")).toBe(0);
  });

  it.each(["cat", "dog"] as const)("a %s is slow in the morning and drowsy in the evening", (kind) => {
    const [dawn, day, dusk] = ["07:30", "14:00", "22:30"].map((text) => live(kind, hours(text), seed));
    const noisy = ({ acts }: Life) => acts.filter((act) => NOISY.includes(act)).length / acts.length;
    expect(noisy(day)).toBeGreaterThan(0.35);
    for (const slow of [dawn, dusk]) {
      expect(noisy(slow)).toBeLessThan(noisy(day) * 0.6);
      expect(noisy(slow)).toBeGreaterThan(0);
      expect(slow.share("walk")).toBeGreaterThan(0);
    }
    expect(dawn.share("stretch")).toBeGreaterThan(day.share("stretch") * 2);
    expect(dusk.share("nap", "sleep")).toBeGreaterThan(day.share("nap", "sleep") + 0.05);
    const naps = ({ steps, acts }: Life) => acts.length / steps.filter(({ pose }) => pose === "nap").length;
    expect(naps(dusk)).toBeLessThan(naps(day) - 2);
  });

  it.each(["cat", "dog"] as const)("a %s has no appetite for toys left right before the night", (kind) => {
    const { acts } = live(kind, hours("23:29"), seed);
    expect(acts.filter((act) => NOISY.includes(act)).length / acts.length).toBeLessThan(0.03);
  });

  it.each(["cat", "dog"] as const)("a %s plays all day as it does without a clock", (kind) => {
    for (const text of ["08:30", "14:00", "21:29"]) expect(live(kind, hours(text), seed).steps).toEqual(live(kind, DAY, seed).steps);
  });
});

it("sleeps at night with reduced motion too, and chews no bone in the slow hours", () => {
  const at: Place = { x: 400, face: "left" };
  const poses = (kind: PetKind, text: string) => new Set(stillSteps(kind, at, hours(text)).map(({ pose }) => pose));
  for (const kind of ["cat", "dog"] as const) expect(poses(kind, "03:00")).toEqual(new Set(["sleep"]));
  expect(poses("dog", "07:30")).toEqual(new Set(["idle", "lie", "nap", "sleep"]));
  expect(poses("dog", "14:00")).toContain("chew");
});

describe("who joins whom", () => {
  const rest = (asleep?: true): Rest => ({ x: 0, face: "left", sleepy: true, ...(asleep && { asleep }) });
  const kinds = (text: string, rests: Rest[], last?: DuetKind) => {
    const random = dice(3);
    const found = new Set<string>();
    for (let i = 0; i < 400; i++) for (let nth = 0; nth < PETS.length; nth++) {
      const duet = pickDuet(PETS, rests, nth, last, random, hours(text));
      if (duet) found.add(`${duet.left} ${duet.kind}`);
    }
    return found;
  };
  const awake = PETS.map(() => rest());

  it.each(["23:30", "00:30", "03:00", "06:59"])("at %s only the two cats lie down together, again and again", (text) => {
    expect(kinds(text, awake)).toEqual(new Set(["0 cuddle"]));
    expect(kinds(text, awake, "cuddle")).toEqual(new Set(["0 cuddle"]));
    expect(kinds(text, [rest(), rest(true), rest(true), rest(true)])).toEqual(new Set(["0 cuddle"]));
  });

  it.each(["07:30", "22:30"])("at %s they are gentle, and leave who still sleeps alone", (text) => {
    expect(kinds(text, awake)).toEqual(new Set(["0 greet", "0 cuddle", "1 greet", "2 greet"]));
    expect(kinds(text, [rest(), rest(true), rest(), rest()])).toEqual(new Set(["2 greet"]));
  });

  it("they do everything by day", () => {
    expect(new Set([...kinds("14:00", awake)].map((found) => found.split(" ")[1]))).toEqual(new Set(["greet", "yarn", "cuddle", "tease", "pass"]));
  });
});

describe("through the hours", () => {
  interface Seen extends Scene {
    scene: Scene;
    ms: number;
    /** It has a part in a duet. */
    joins: boolean;
  }
  let host: HTMLDivElement;
  let root: Root;
  let log: Seen[][];
  let began: number;
  let from: Date;
  const RANGES = lanes(HEADER, PETS.length);
  const now = () => new Date(from.getTime() + performance.now() - began);

  interface State { mood?: PetMood; still?: boolean; hidden?: boolean }
  function One({ nth, part, onRest, mood = "play", still = false, hidden = false }: State & { nth: number; part: Part | undefined; onRest: (nth: number, at: Rest | undefined) => void }) {
    const scene = usePetPlay({ kind: PET_KIND[PETS[nth]], nth, mood, range: RANGES[nth], whole: HEADER, part, onRest, still, hidden, now });
    useLayoutEffect(() => {
      const { scene: was } = log[nth][log[nth].length - 1] ?? {};
      if (was !== scene) log[nth].push({ ...scene, scene, ms: performance.now() - began, joins: part !== undefined });
    }, [nth, scene, part]);
    return null;
  }
  function All(state: State) {
    const { mood = "play", still, hidden } = state;
    const { parts, rest } = usePetDirector({ pets: PETS, ranges: RANGES, open: mood === "play" && !still && !hidden, now });
    return PETS.map((pet, nth) => <One key={pet} nth={nth} part={parts?.[nth]} onRest={rest} {...state} />);
  }
  const draw = (state: State = {}) => act(() => root.render(<All {...state} />));
  /** Lets every timer of the next `ms` go off, each in a render of its own. */
  const pass = (ms: number) => {
    const end = performance.now() + ms;
    const alarm = window.setTimeout(() => {}, ms);
    while (performance.now() < end) act(() => { vi.advanceTimersToNextTimer(); });
    window.clearTimeout(alarm);
  };
  const open = (text: string, state?: State) => {
    from = time(text);
    began = performance.now();
    draw(state);
  };
  const last = () => log.map((scenes) => scenes[scenes.length - 1]);
  const poses = () => last().map(({ pose }) => pose);
  const since = (ms: number) => log.map((scenes) => scenes.filter((scene) => scene.ms >= ms));
  /** Each pet walks or leaps to where it goes: it is nowhere at once. */
  const smooth = () => log.forEach((scenes) => scenes.forEach(({ x, move }, i) => {
    if (i && x !== scenes[i - 1].x) expect(move).toBeGreaterThan(0);
  }));

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockImplementation(dice(7));
    log = PETS.map(() => []);
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    expect(vi.getTimerCount()).toBe(0);
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("the night is quiet, the cats lie down together a few times at most, and no dog wakes for it", () => {
    open("23:30");
    pass(7.4 * 60 * MINUTE);
    log.forEach((scenes, nth) => {
      for (const { pose, ball, bubble } of scenes) {
        expect(LOUD).not.toContain(pose);
        expect([ball, bubble]).toEqual([undefined, undefined]);
      }
      if (nth < 2) return;
      expect(scenes.some(({ joins }) => joins)).toBe(false);
      expect(new Set(scenes.slice(1).map(({ x }) => x)).size).toBe(1);
      expect(new Set(scenes.map(({ pose }) => pose))).toEqual(new Set(["idle", "nap", "sleep", "lie"]));
    });
    const together = log[0].filter(({ joins }, i) => joins && !log[0][i - 1]?.joins).map(({ ms }) => ms);
    expect(together.length).toBeGreaterThan(0);
    expect(together.length).toBeLessThanOrEqual(6);
    together.slice(1).forEach((ms, i) => expect(ms - together[i]).toBeGreaterThan(60 * MINUTE));
    const [a, b] = log.map((scenes) => scenes.filter(({ joins, pose }) => joins && pose === "sleep"));
    expect(a.map(({ x }) => x + PET)).toEqual(b.map(({ x }) => x + 2));
    smooth();
  }, 30_000);

  it("the evening's last act ends on its own before they lie down for the night", () => {
    open("23:10");
    pass(20 * MINUTE);
    const before = last();
    pass(1);
    expect(last()).toEqual(before);
    pass(3 * MINUTE);
    const after = since(23 * MINUTE - 1000);
    expect(poses()).toEqual(["sleep", "sleep", "sleep", "sleep"]);
    after.forEach((scenes) => scenes.forEach(({ ball }) => expect(ball).toBeUndefined()));
    smooth();
  });

  it("the morning wakes each of them within a minute or so, with a stretch", () => {
    open("06:40");
    pass(20 * MINUTE - 1);
    expect(poses().filter((pose) => pose === "sleep").length).toBeGreaterThan(2);
    const asleep = poses().map((pose) => pose === "sleep");
    pass(75_000);
    since(20 * MINUTE).forEach((scenes, nth) => {
      if (!asleep[nth]) return;
      const up = scenes.findIndex(({ pose }) => pose !== "sleep");
      expect(scenes[up].pose).toBe("stretch");
      if (scenes[up + 1]) expect(scenes[up + 1].ms - scenes[up].ms).toBeGreaterThanOrEqual(STRETCH_MS - 1);
    });
    pass(10 * MINUTE);
    expect(since(22 * MINUTE).some((scenes) => scenes.some(({ pose }) => pose === "walk"))).toBe(true);
    smooth();
  });

  it("has a timer or two for each at every hour, and none in the background or while it works", () => {
    for (const text of ["23:25", "03:00", "06:55", "08:25", "14:00", "21:25"]) {
      open(text);
      for (let i = 0; i < 10; i++) {
        pass(MINUTE);
        expect(vi.getTimerCount()).toBeGreaterThanOrEqual(PETS.length);
        expect(vi.getTimerCount()).toBeLessThanOrEqual(PETS.length + 1); // the end of a duet
      }
      draw({ hidden: true });
      expect(vi.getTimerCount()).toBe(0);
      const before = last().map(({ x }) => x);
      vi.advanceTimersByTime(MINUTE);
      expect(last().map(({ x }) => x)).toEqual(before);
      draw({ mood: "work" });
      pass(1000);
      expect(poses()).toEqual(["work", "work", "work", "work"]);
      expect(vi.getTimerCount()).toBe(0);
    }
  });

  it("sleeps on when the page is looked at again at night, and is up when that is in the morning", () => {
    open("03:00");
    pass(2 * MINUTE);
    expect(poses()).toEqual(["sleep", "sleep", "sleep", "sleep"]);
    draw({ hidden: true });
    pass(30 * MINUTE);
    const seen = performance.now() - began;
    draw();
    pass(MINUTE);
    since(seen).forEach((scenes) => expect(new Set(scenes.map(({ pose }) => pose))).toEqual(new Set(["sleep"])));
    draw({ hidden: true });
    pass(6 * 60 * MINUTE);
    draw();
    expect(poses()).toEqual(["idle", "idle", "idle", "idle"]);
    pass(5 * MINUTE);
    expect(since(6 * 60 * MINUTE).some((scenes) => scenes.some(({ pose }) => LOUD.includes(pose)))).toBe(true);
  });

  it("keeps them company at work at night, and lies down again after it", () => {
    open("00:30");
    pass(2 * MINUTE);
    draw({ mood: "work" });
    pass(MINUTE);
    expect(poses()).toEqual(["work", "work", "work", "work"]);
    draw();
    const done = performance.now() - began;
    pass(30_000);
    since(done).forEach((scenes) => expect(scenes.map(({ pose }) => pose)).toEqual(["idle", "nap", "sleep"]));
    smooth();
  });

  it("only sleeps with reduced motion, where it is, and changes its pose again in the morning", () => {
    open("06:30", { still: true });
    pass(29 * MINUTE);
    const at = last().map(({ x }) => x);
    since(5000).forEach((scenes) => expect(new Set(scenes.map(({ pose }) => pose))).toEqual(new Set(["sleep"])));
    pass(5 * MINUTE);
    since(32 * MINUTE).forEach((scenes) => expect(new Set(scenes.map(({ pose }) => pose)).size).toBeGreaterThan(1));
    log.forEach((scenes, nth) => scenes.forEach(({ x, move }) => expect([x, move]).toEqual([at[nth], 0])));
  });

  it("meets as before by day, and seldom in the evening", () => {
    const meetings = (text: string) => {
      log = PETS.map(() => []);
      open(text);
      pass(110 * MINUTE);
      draw({ mood: "work" });
      return log.map((scenes) => scenes.filter(({ joins }, i) => joins && !scenes[i - 1]?.joins).length).reduce((a, b) => a + b) / 2;
    };
    const [day, evening] = [meetings("14:00"), meetings("21:35")];
    expect(day).toBeGreaterThan(20);
    expect(evening).toBeGreaterThan(0);
    expect(evening).toBeLessThan(day / 2);
  }, 30_000);
});
