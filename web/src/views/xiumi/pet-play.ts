// What a pet does while nothing goes on: acts one after another, each a few steps, and after enough of them a nap that
// turns into sleep; at night it sleeps and only stirs now and then. Only plans; use-pet-play.ts carries the steps out.
// Places are px from the page's left edge.
import { STRETCH_MS, type PetKind, type PetPose } from "../../lib/xiumi-pet";
import { DAY, type Hours, type Part } from "./pet-hours";

/** A pet's own width, in px (xiumi-pet.css, `.xiumi-pet`). */
export const PET = 52;
/** The ball's, in px (`.xiumi-ball`). */
export const BALL = 10;
/** Which way it looks. It is drawn looking left. */
export type Face = "left" | "right";

/** The part of the header a pet has to itself. Without `roams` it is just the pet's own place. */
export interface PetRange {
  left: number;
  right: number;
  roams: boolean;
}

export interface Ball {
  x: number;
  /** How far it has turned, in degrees. */
  spin: number;
}

/** What two pets that greet each other have over their heads; `x` is its middle. */
export interface Bubble {
  x: number;
  kind: "heart" | "note";
}

export interface Step {
  pose: PetPose;
  face: Face;
  /** Where the pet is at the end of the step. */
  x: number;
  /** How long it takes to get there; the step itself lasts `ms`. */
  move: number;
  ms: number;
  ball?: Ball;
  bubble?: Bubble;
}

export interface Place {
  x: number;
  face: Face;
}

/** What a pet keeps in mind from one act to the next. */
export interface Mind {
  last?: Act;
  /** Acts until the next nap. */
  awake: number;
  /** How many more times it sleeps on before it stirs; only there while it sleeps through the night. */
  asleep?: number;
}

type Random = () => number;
export type Act = "walk" | "groom" | "ball" | "wand" | "romp" | "wave" | "bone" | "stretch" | "lie" | "look";
type Plan = (at: Place, range: PetRange, random: Random) => Step[];
type Acts = Partial<Record<Act, { weight: number; roams?: true; plan: Plan }>>;

/** The narrowest part of the header, in px, that one of several pets gets, and what is kept free between two parts: a pet
 *  that wags or leaps at the end of its own part stays off its neighbour. */
export const LANE_MIN = 132;
export const LANE_GAP = 12;

const STROLL = 24; // px a second
export const WALK = 34;
export const TROT = 60;
export const DASH = 90;
const NEAR = 40; // px; a shorter walk is not worth getting up for
const HOP = 16;
export const SHORT = 6; // px it stops short of the ball, so the ball does not lie on its face
const AHEAD = 20; // px in front of its paws the ball lies before the first leap

export const between = (random: Random, from: number, to: number) => from + random() * (to - from);
const sign = (face: Face) => (face === "left" ? -1 : 1);
export const other = (face: Face): Face => (face === "left" ? "right" : "left");
/** How far a pet can go from `x` toward `face`. */
const room = (range: PetRange, x: number, face: Face) => Math.max(0, face === "left" ? x - range.left : range.right - PET - x);
const roomier = (range: PetRange, x: number): Face => (room(range, x, "left") >= room(range, x, "right") ? "left" : "right");
/** The ball's place at the front paws of a pet at `x`. */
const atPaws = (x: number, face: Face) => (face === "left" ? x : x + PET - BALL);

/** How far a ball that rolls `px` turns, in degrees. */
export const turns = (px: number) => Math.round((px / (BALL / 2)) * (180 / Math.PI));

export const clampPet = (range: PetRange, x: number) => Math.max(range.left, Math.min(range.right - PET, x));
/** Whether a step planned for another range still stays inside this one. */
export const fits = (range: PetRange, step: Pick<Step, "x" | "ball">) =>
  step.x === clampPet(range, step.x) && (!step.ball || (step.ball.x >= range.left && step.ball.x <= range.right - BALL));

/** The parts of `range`, from the left, for as many of `count` pets as have room; never none. They do not touch. */
export function lanes(range: PetRange, count: number): PetRange[] {
  const width = range.right - range.left + LANE_GAP;
  const fit = range.roams ? Math.max(1, Math.min(count, Math.floor(width / (LANE_MIN + LANE_GAP)))) : 1;
  if (fit === 1) return [range];
  const each = width / fit;
  return Array.from({ length: fit }, (_, i) => ({
    left: Math.ceil(range.left + i * each),
    right: Math.floor(range.left + (i + 1) * each - LANE_GAP),
    roams: true,
  }));
}

const stay = (at: Place, pose: PetPose, ms: number): Step => ({ pose, ...at, move: 0, ms });

function go(from: number, x: number, face: Face, speed: number): Step {
  const ms = Math.round((Math.abs(x - from) / speed) * 1000);
  return { pose: "walk", face, x, move: ms, ms };
}

const walk = (speed: number, most: number): Plan => (at, range, random) => {
  let face: Face = random() < 0.5 ? "left" : "right";
  if (room(range, at.x, face) < NEAR) face = other(face);
  const far = Math.min(room(range, at.x, face), between(random, NEAR, most));
  return [go(at.x, at.x + sign(face) * far, face, speed)];
};

/** A dog tears off to the far end and back, with a leap at every turn. */
function romp(at: Place, range: PetRange, random: Random): Step[] {
  let { x } = at;
  let face = roomier(range, x);
  const steps: Step[] = [stay({ x, face }, "crouch", 700)];
  const runs = 2 + Math.floor(random() * 2);
  for (let i = 0; i < runs; i++) {
    const to = x + sign(face) * Math.min(room(range, x, face), between(random, 60, 160));
    steps.push(stay({ x, face }, "pounce", 420), go(x, to, face, DASH));
    x = to;
    face = other(face);
  }
  return steps;
}

/** The ball lies in front of it, it leaps, the ball rolls off and it runs after it, a few times over. */
function chase(at: Place, range: PetRange, random: Random): Step[] {
  let face = roomier(range, at.x);
  let x = at.x;
  let ball: Ball = { x: atPaws(x, face) + sign(face) * Math.min(AHEAD, room(range, x, face)), spin: 0 };
  const roll = (to: number) => {
    ball = { x: to, spin: ball.spin + turns(to - ball.x) };
  };
  const steps: Step[] = [{ ...stay({ x, face }, "crouch", 1500), ball }];
  const rounds = 2 + Math.floor(random() * 2);
  for (let i = 0; i < rounds; i++) {
    // too close to an end: the leap sends the ball back under it, and it turns around
    const back = room(range, x, face) < NEAR;
    const toward = back ? other(face) : face;
    const far = Math.min(room(range, x, toward), between(random, 45, 95));
    const to = x + sign(toward) * far;
    const leap = back ? x : x + sign(face) * Math.min(HOP, far);
    roll(atPaws(to, toward));
    steps.push({ pose: "pounce", face, x: leap, move: 300, ms: 420, ball });
    face = toward;
    x = to - sign(face) * SHORT;
    steps.push({ ...go(leap, x, face, TROT), ball });
    steps.push({ ...stay({ x, face }, "crouch", between(random, 900, 1500)), ball });
  }
  return steps;
}

/** With no room to roll, it holds the ball and pats it. */
function pat(at: Place): Step[] {
  const place = atPaws(at.x, at.face);
  const inward = -sign(at.face) * 4;
  return [0, 1, 0, 1, 0].map((near) => ({
    ...stay(at, near ? "pounce" : "crouch", near ? 420 : 1200),
    ball: { x: place + near * inward, spin: near * turns(inward) },
  }));
}

const hold = (pose: PetPose, from: number, to: number): Plan => (at, _, random) => [stay(at, pose, between(random, from, to))];
const ball: Plan = (at, range, random) => (range.roams ? chase(at, range, random) : pat(at));

const ACTS: Record<PetKind, Acts> = {
  cat: {
    walk: { weight: 4, roams: true, plan: walk(WALK, 220) },
    ball: { weight: 3, plan: ball },
    groom: { weight: 2, plan: hold("groom", 4500, 6500) },
    wand: { weight: 2, plan: hold("reach", 5000, 7500) },
  },
  dog: {
    walk: { weight: 3, roams: true, plan: walk(WALK, 220) },
    romp: { weight: 2, roams: true, plan: romp },
    ball: { weight: 3, plan: ball },
    bone: { weight: 2, plan: hold("chew", 6000, 9000) },
    wave: { weight: 2, plan: hold("wave", 2600, 4200) },
  },
};

const stroll = { roams: true, plan: walk(STROLL, 140) } as const;
const stretch = hold("stretch", STRETCH_MS, STRETCH_MS);
const look = hold("idle", 3000, 6000);
const lie = hold("lie", 6000, 10_000);

/** What it does in the slow hours, over what is left of the day's acts. */
const SLOW: Record<"dawn" | "dusk", Record<PetKind, Acts>> = {
  dawn: {
    cat: { stretch: { weight: 4, plan: stretch }, walk: { weight: 3, ...stroll }, groom: { weight: 3, plan: hold("groom", 3000, 5000) } },
    dog: { stretch: { weight: 4, plan: stretch }, walk: { weight: 3, ...stroll }, lie: { weight: 2, plan: lie } },
  },
  dusk: {
    cat: { groom: { weight: 3, plan: hold("groom", 4500, 6500) }, walk: { weight: 2, ...stroll }, look: { weight: 2, plan: look } },
    dog: { lie: { weight: 4, plan: lie }, walk: { weight: 2, ...stroll }, look: { weight: 1, plan: look } },
  },
};

type Entry = [Act, NonNullable<Acts[Act]>];

function actsAt(kind: PetKind, { part, play }: Hours): Entry[] {
  if (part !== "dawn" && part !== "dusk") return Object.entries(ACTS[kind]) as Entry[];
  const slow = SLOW[part][kind];
  return (Object.entries({ ...ACTS[kind], ...slow }) as Entry[]).map(([act, it]) => [act, act in slow ? it : { ...it, weight: it.weight * play }]);
}

/** Any act but the last one, the heavier the likelier. */
function pick(kind: PetKind, range: PetRange, last: Act | undefined, random: Random, hours: Hours): [Act, Plan] {
  const open = actsAt(kind, hours).filter(([act, { roams }]) => act !== last && (range.roams || !roams));
  let at = random() * open.reduce((sum, [, { weight }]) => sum + weight, 0);
  const [act, { plan }] = open.find(([, { weight }]) => (at -= weight) < 0) ?? open[0];
  return [act, plan];
}

type Span = readonly [least: number, most: number];

/** Acts between two naps, how long it sleeps at a time and how long it sits after an act. */
const PACE: Record<Part, { acts: Span; sleep: Span; rest: Span }> = {
  day: { acts: [7, 10], sleep: [40_000, 80_000], rest: [1500, 4000] },
  dawn: { acts: [6, 8], sleep: [40_000, 80_000], rest: [3000, 6000] },
  dusk: { acts: [4, 6], sleep: [50_000, 100_000], rest: [3000, 6000] },
  night: { acts: [4, 6], sleep: [50_000, 70_000], rest: [1500, 3000] },
};

export function awakeFor(random: Random, { part }: Hours = DAY) {
  const [least, most] = PACE[part].acts;
  return least + Math.floor(random() * (most - least + 1));
}

/** How many times in a row it sleeps on at night, for about a minute each, before it stirs. */
const DEEP: Record<PetKind, Span> = { cat: [5, 10], dog: [12, 20] };

/** What wakes it at night for a moment: a dog lifts its head or turns over, a cat sits up, washes or takes a few steps. */
function stir(kind: PetKind, at: Place, range: PetRange, random: Random): Step[] {
  const which = random();
  if (kind === "dog") {
    const up = stay(at, "lie", between(random, 2500, 4500));
    return which < 0.6 ? [up] : [up, stay({ x: at.x, face: other(at.face) }, "nap", 2000)];
  }
  const steps = [stay(at, "idle", between(random, 2000, 4000))];
  if (which >= 0.75 && range.roams) steps.push(...walk(STROLL, 90)(at, range, random));
  else if (which >= 0.45) steps.push(stay(at, "groom", between(random, 2500, 4500)));
  const { x, face } = steps[steps.length - 1];
  return [...steps, stay({ x, face }, "idle", between(random, ...PACE.night.rest))];
}

/** It lies down and sleeps, stirs and lies down again. The sleep is planned about a minute at a time, so that the morning
 *  wakes it that soon, even on a computer that was asleep itself. */
function nightAct(kind: PetKind, mind: Mind, at: Place, range: PetRange, random: Random): { steps: Step[]; mind: Mind } {
  const { awake, asleep } = mind;
  const sleep = () => stay(at, "sleep", between(random, ...PACE.night.sleep));
  if (asleep === undefined) {
    const [least, most] = DEEP[kind];
    return { steps: [stay(at, "nap", between(random, 6000, 10_000)), sleep()], mind: { awake, asleep: Math.round(between(random, least, most)) - 1 } };
  }
  if (asleep > 0) return { steps: [sleep()], mind: { awake, asleep: asleep - 1 } };
  return { steps: stir(kind, at, range, random), mind: { awake } };
}

/** The steps of what it does next, and what it has in mind after that. */
export function nextAct(kind: PetKind, mind: Mind, at: Place, range: PetRange, random: Random, hours: Hours = DAY): { steps: Step[]; mind: Mind } {
  if (hours.part === "night") return nightAct(kind, mind, at, range, random);
  if (mind.asleep !== undefined) return { steps: [stay(at, "stretch", STRETCH_MS)], mind: { last: "stretch", awake: awakeFor(random, hours) } };
  const { acts, sleep, rest } = PACE[hours.part];
  // it may have woken at a livelier hour
  const awake = Math.min(mind.awake, acts[1]);
  if (awake <= 0) {
    return {
      steps: [stay(at, "nap", between(random, 14_000, 22_000)), stay(at, "sleep", between(random, ...sleep)), stay(at, "stretch", STRETCH_MS)],
      mind: { awake: awakeFor(random, hours) },
    };
  }
  const [act, plan] = pick(kind, range, mind.last, random, hours);
  const steps = plan(at, range, random);
  const end = steps[steps.length - 1];
  return { steps: [...steps, stay({ x: end.x, face: end.face }, "idle", between(random, ...rest))], mind: { last: act, awake: awake - 1 } };
}

const STILL: Record<Part, Record<PetKind, readonly PetPose[]>> = {
  day: { cat: ["idle", "groom", "idle", "nap", "sleep"], dog: ["idle", "chew", "idle", "nap", "sleep"] },
  dawn: { cat: ["idle", "groom", "idle", "nap", "sleep"], dog: ["idle", "lie", "idle", "nap", "sleep"] },
  dusk: { cat: ["idle", "groom", "nap", "sleep"], dog: ["idle", "lie", "nap", "sleep"] },
  night: { cat: ["sleep"], dog: ["sleep"] },
};

/** Under reduced motion it only changes how it sits, now and then, where it is. */
export const stillSteps = (kind: PetKind, at: Place, { part }: Hours = DAY): Step[] => STILL[part][kind].map((pose) => stay(at, pose, pose === "sleep" ? 60_000 : 20_000));
