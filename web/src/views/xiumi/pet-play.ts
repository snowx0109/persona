// What the cat does while nothing goes on: acts one after another, each a few steps, and after enough of them a nap that
// turns into sleep. Only plans; use-pet-play.ts carries the steps out. Places are px from the page's left edge.
import { STRETCH_MS, type PetPose } from "../../lib/xiumi-pet";

/** The cat's own width, in px (xiumi-pet.css, `.xiumi-pet`). */
export const CAT = 52;
/** The ball's, in px (`.xiumi-ball`). */
export const BALL = 10;
/** Which way it looks. It is drawn looking left. */
export type Face = "left" | "right";

/** The part of the header the cat has to itself. Without `roams` it is just the cat's own place. */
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

export interface Step {
  pose: PetPose;
  face: Face;
  /** Where the cat is at the end of the step. */
  x: number;
  /** How long it takes to get there; the step itself lasts `ms`. */
  move: number;
  ms: number;
  ball?: Ball;
}

export interface Place {
  x: number;
  face: Face;
}

/** What the cat keeps in mind from one act to the next. */
export interface Mind {
  last?: Act;
  /** Acts until the next nap. */
  awake: number;
}

type Random = () => number;
export type Act = "walk" | "groom" | "ball" | "wand";

const WALK = 34; // px a second
const TROT = 60;
const NEAR = 40; // px; a shorter walk is not worth getting up for
const HOP = 16;
const SHORT = 6; // px it stops short of the ball, so the ball does not lie on its face
const AHEAD = 20; // px in front of its paws the ball lies before the first leap

const between = (random: Random, from: number, to: number) => from + random() * (to - from);
const sign = (face: Face) => (face === "left" ? -1 : 1);
const other = (face: Face): Face => (face === "left" ? "right" : "left");
/** How far the cat can go from `x` toward `face`. */
const room = (range: PetRange, x: number, face: Face) => Math.max(0, face === "left" ? x - range.left : range.right - CAT - x);
const roomier = (range: PetRange, x: number): Face => (room(range, x, "left") >= room(range, x, "right") ? "left" : "right");
/** The ball's place at the front paws of a cat at `x`. */
const atPaws = (x: number, face: Face) => (face === "left" ? x : x + CAT - BALL);

/** How far a ball that rolls `px` turns, in degrees. */
const turns = (px: number) => Math.round((px / (BALL / 2)) * (180 / Math.PI));

export const clampCat = (range: PetRange, x: number) => Math.max(range.left, Math.min(range.right - CAT, x));
/** Whether a step planned for another range still stays inside this one. */
export const fits = (range: PetRange, step: Pick<Step, "x" | "ball">) =>
  step.x === clampCat(range, step.x) && (!step.ball || (step.ball.x >= range.left && step.ball.x <= range.right - BALL));

const stay = (at: Place, pose: PetPose, ms: number): Step => ({ pose, ...at, move: 0, ms });

function go(from: number, x: number, face: Face, speed: number): Step {
  const ms = Math.round((Math.abs(x - from) / speed) * 1000);
  return { pose: "walk", face, x, move: ms, ms };
}

function walk(at: Place, range: PetRange, random: Random): Step[] {
  let face: Face = random() < 0.5 ? "left" : "right";
  if (room(range, at.x, face) < NEAR) face = other(face);
  const far = Math.min(room(range, at.x, face), between(random, NEAR, 220));
  return [go(at.x, at.x + sign(face) * far, face, WALK)];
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

const ACTS: Record<Act, { weight: number; roams?: true; plan: (at: Place, range: PetRange, random: Random) => Step[] }> = {
  walk: { weight: 4, roams: true, plan: walk },
  ball: { weight: 3, plan: (at, range, random) => (range.roams ? chase(at, range, random) : pat(at)) },
  groom: { weight: 2, plan: (at, _, random) => [stay(at, "groom", between(random, 4500, 6500))] },
  wand: { weight: 2, plan: (at, _, random) => [stay(at, "reach", between(random, 5000, 7500))] },
};

/** Any act but the last one, the heavier the likelier. */
function pick(range: PetRange, last: Act | undefined, random: Random): Act {
  const open = (Object.keys(ACTS) as Act[]).filter((act) => act !== last && (range.roams || !ACTS[act].roams));
  let at = random() * open.reduce((sum, act) => sum + ACTS[act].weight, 0);
  return open.find((act) => (at -= ACTS[act].weight) < 0) ?? open[0];
}

export const awakeFor = (random: Random) => 7 + Math.floor(random() * 4);

/** The steps of what it does next, and what it has in mind after that. */
export function nextAct(mind: Mind, at: Place, range: PetRange, random: Random): { steps: Step[]; mind: Mind } {
  if (mind.awake <= 0) {
    return {
      steps: [stay(at, "nap", between(random, 14_000, 22_000)), stay(at, "sleep", between(random, 40_000, 80_000)), stay(at, "stretch", STRETCH_MS)],
      mind: { awake: awakeFor(random) },
    };
  }
  const act = pick(range, mind.last, random);
  const steps = ACTS[act].plan(at, range, random);
  const end = steps[steps.length - 1];
  return { steps: [...steps, stay({ x: end.x, face: end.face }, "idle", between(random, 1500, 4000))], mind: { last: act, awake: mind.awake - 1 } };
}

const STILL: readonly PetPose[] = ["idle", "groom", "idle", "nap", "sleep"];

/** Under reduced motion it only changes how it sits, now and then, where it is. */
export const stillSteps = (at: Place): Step[] => STILL.map((pose) => stay(at, pose, pose === "sleep" ? 60_000 : 20_000));
