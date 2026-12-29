// What two neighbours do together now and then: both walk up to the line between their parts of the header, and one or both
// cross it. Only plans; use-pet-director.ts picks the moment and use-pet-play.ts carries each one's steps out. In a plan a
// pet's place is told from its own side of that line, in px from the line to the edge of its box that is nearer to it, less
// than 0 where it stands over the line. So one plan serves either side.
import { PET_KIND, STRETCH_MS, type PetId, type PetPose } from "../../lib/xiumi-pet";
import { DAY, type Hours } from "./pet-hours";
import {
  BALL, between, clampPet, DASH, LANE_GAP, other, PET, SHORT, TROT, turns, WALK,
  type Ball, type Bubble, type Face, type PetRange, type Place, type Step,
} from "./pet-play";

export type DuetKind = "greet" | "pass" | "yarn" | "tease" | "cuddle";

/** A pet between two acts, where it could be asked to join another. */
export interface Rest extends Place {
  /** Its next nap is near. */
  sleepy: boolean;
  /** It sleeps through the night, and only another cat that lies down with it may wake it. */
  asleep?: true;
}

export interface Actor {
  pet: PetId;
  lane: PetRange;
  at: Place;
}

export interface Duet {
  /** The steps of the left one and of the right one; both take `ms`. */
  parts: readonly [Step[], Step[]];
  ms: number;
}

/** What one of them does in a beat. It looks at the other one unless it walks or is `away`. */
interface Cue {
  pose: PetPose;
  /** Where to; without it, it stays. */
  to?: number;
  /** px a second, for a walk. */
  speed?: number;
  /** At least; a beat lasts as long as the longer of the two. */
  ms?: number;
  away?: true;
}

type Random = () => number;

const LINE_UP = 5000; // ms at most for the walk up to the line, however wide the header is
const HOP_MS = 300;
const STEADY = 400; // ms; one that would wait less than this for the other walks slower instead

// Near edges, in px from the line. Standing or asleep, every pet's nose is about 3 to 4 px inside its box, and a sitting
// cat's chest about 11, so these leave 4 to 8 px between what is drawn of two pets. Only the paw that taps touches.
const NOSE = 0;
const CLOSE = -1;
const SNIFF = -15;
/** The nearest to the line that is still its own part. */
const HOME = LANE_GAP / 2;

/** Two pets' steps, told in beats that both start together. The ball is the first one's. */
class Script {
  private readonly line: number;
  private readonly span: PetRange;
  private readonly roles: { side: -1 | 1; lane: PetRange; x: number; steps: Step[] }[];
  private ball?: Ball;
  private ms = 0;

  /** `swap`: the first of the two is the right one. */
  constructor(left: Actor, right: Actor, private readonly swap: boolean) {
    this.line = Math.round((left.lane.right + right.lane.left) / 2);
    this.span = { left: left.lane.left, right: right.lane.right, roams: true };
    const roles = [left, right].map(({ lane, at }, i) => ({ side: i ? 1 as const : -1 as const, lane, x: at.x, steps: [] }));
    this.roles = swap ? roles.reverse() : roles;
  }

  /** px from the line at which `role` has the end of its own part at its back. */
  far(role: 0 | 1) {
    const { side, lane } = this.roles[role];
    return side < 0 ? this.line - PET - lane.left : lane.right - PET - this.line;
  }

  /** Rolls the ball so that its near edge is `at` px from the line on `role`'s side. */
  roll(role: 0 | 1, at: number) {
    const x = this.roles[role].side < 0 ? this.line - at - BALL : this.line + at;
    this.ball = { x, spin: this.ball ? this.ball.spin + turns(x - this.ball.x) : 0 };
  }

  beat(first: Cue, second: Cue, bubble?: Bubble["kind"]) {
    const plans = [first, second].map((cue, i) => this.plan(i, cue));
    const ms = Math.max(...plans.map((plan) => plan.ms));
    plans.forEach((plan, i) => {
      const { steps } = this.roles[i];
      const held = i === 0 ? { ...(this.ball && { ball: this.ball }), ...(bubble && { bubble: { x: this.line, kind: bubble } }) } : {};
      const add = (step: Step) => step.ms > 0 && steps.push({ ...step, ...held });
      const wait = ms - plan.ms;
      if (plan.pose !== "walk") add({ ...plan, ms });
      else if (plan.ms && wait < STEADY) add({ ...plan, move: ms, ms });
      else {
        add(plan);
        add({ pose: "idle", face: this.toward(i), x: plan.x, move: 0, ms: wait });
      }
    });
    this.ms += ms;
  }

  end(): Duet {
    const [first, second] = this.roles.map(({ steps }) => steps);
    return { parts: this.swap ? [second, first] : [first, second], ms: this.ms };
  }

  private toward = (role: number): Face => (this.roles[role].side < 0 ? "right" : "left");

  private plan(i: number, { pose, to, speed = WALK, ms = 0, away }: Cue): Step {
    const role = this.roles[i];
    const from = role.x;
    if (to !== undefined) role.x = clampPet(to < HOME ? this.span : role.lane, role.side < 0 ? this.line - to - PET : this.line + to);
    const { x } = role;
    const far = Math.abs(x - from);
    if (pose === "walk") {
      const move = Math.round(Math.min((far / speed) * 1000, LINE_UP));
      return { pose, face: x < from ? "left" : "right", x, move, ms: move };
    }
    return { pose, face: away ? other(this.toward(i)) : this.toward(i), x, move: far ? HOP_MS : 0, ms };
  }
}

const walk = (to: number, speed?: number): Cue => ({ pose: "walk", to, speed });
const hold = (pose: PetPose, ms: number, away?: true): Cue => ({ pose, ms, away });
const leap = (to: number): Cue => ({ pose: "pounce", to, ms: 420 });
/** Somewhere in its own part, off the line. */
const home = (random: Random) => walk(between(random, 28, 76));

/** Nose to nose under a heart or a note, then each back to its own part. */
function greet(play: Script, random: Random) {
  play.beat(walk(NOSE), walk(NOSE));
  play.beat(hold("greet", 600), hold("greet", 600));
  play.beat(hold("greet", 2800), hold("greet", 2800), random() < 0.6 ? "heart" : "note");
  play.beat(home(random), home(random));
}

/** The first rolls the ball over the line, the other runs for it, is pleased with itself and rolls it back. */
function pass(play: Script, back: PetPose) {
  play.beat(walk(30), walk(48));
  play.roll(0, 10);
  play.beat(hold("crouch", 1100), hold("idle", 1100));
  play.roll(1, 20 - SHORT);
  play.beat(leap(24), hold("crouch", 420));
  play.beat(hold("idle", 0), walk(20, TROT));
  play.beat(walk(48), hold("greet", 1500));
  play.beat(hold("crouch", 800), hold("crouch", 800));
  play.roll(0, 24 - SHORT);
  play.beat(hold("crouch", 420), leap(14));
  play.beat(walk(24, TROT), hold("idle", 0));
  play.beat(hold("greet", 1800), hold(back, 1800));
}

/** The yarn between two cats that take turns at it, until one sends it off and both run after it. */
function yarn(play: Script, random: Random) {
  play.beat(walk(26), walk(26));
  play.roll(0, -BALL / 2);
  play.beat(hold("crouch", 1300), hold("crouch", 1300));
  play.roll(1, 26 - SHORT);
  play.beat(leap(14), hold("crouch", 420));
  play.beat(hold("crouch", 700), hold("crouch", 700));
  play.roll(0, 14 - SHORT);
  play.beat(hold("crouch", 420), leap(14));
  play.beat(hold("crouch", 700), hold("crouch", 700));
  // it stops past the far side of the one that chases it, still in that one's part
  const far = Math.floor(Math.min(play.far(1) - SHORT, between(random, 66, 110)));
  play.roll(1, far + PET + SHORT - BALL);
  play.beat(leap(HOME), hold("crouch", 420));
  play.beat(walk(24 - far, TROT), walk(far, TROT));
  play.beat(hold("idle", 1300), hold("crouch", 1300, true));
  play.beat(home(random), hold("crouch", 0, true));
}

/** A dog comes to sniff at a cat, which taps its nose, turns and walks off; the dog goes home pleased all the same. */
function tease(play: Script, random: Random) {
  play.beat(walk(HOME), walk(40));
  play.beat(hold("idle", 600), hold("idle", 600));
  play.beat(hold("idle", 0), walk(SNIFF));
  play.beat(hold("idle", 1700), hold("greet", 1700));
  play.beat(hold("tap", 1000), hold("greet", 1000));
  play.beat(hold("idle", 420), leap(2));
  play.beat(walk(46), hold("greet", 0));
  play.beat(hold("idle", 1500, true), hold("greet", 1500));
  play.beat(hold("idle", 0, true), home(random));
}

/** Two cats sleep head to head, and stretch once each is back in its own part. At night they sleep on for minutes, and
 *  one that was asleep looks up before it comes. */
function cuddle(play: Script, random: Random, night: boolean) {
  if (night) play.beat(hold("idle", 1500), hold("idle", 1500));
  play.beat(walk(CLOSE), walk(CLOSE));
  const nap = between(random, 6000, 9000);
  play.beat(hold("nap", nap), hold("nap", nap));
  const sleep = night ? between(random, 240_000, 480_000) : between(random, 35_000, 55_000);
  play.beat(hold("sleep", sleep), hold("sleep", sleep));
  play.beat(hold("idle", 1000), hold("idle", 1000));
  play.beat(home(random), home(random));
  play.beat(hold("stretch", STRETCH_MS), hold("stretch", STRETCH_MS));
}

export function planDuet(kind: DuetKind, left: Actor, right: Actor, random: Random, { part }: Hours = DAY): Duet {
  const [a, b] = [left, right].map(({ pet }) => PET_KIND[pet]);
  // a ball's look is its owner's: with a dog there it is the dog's, and it is the cat that is sniffed at
  const swap = a === b ? random() < 0.5 : (kind === "tease" ? b : a) === "cat";
  const play = new Script(left, right, swap);
  if (kind === "greet") greet(play, random);
  else if (kind === "pass") pass(play, a === b ? "wave" : "idle");
  else if (kind === "yarn") yarn(play, random);
  else if (kind === "tease") tease(play, random);
  else cuddle(play, random, part === "night");
  return play.end();
}

/** What these two could do together, the heavier the likelier: only what is gentle outside the day, and at night only
 *  two cats that sleep side by side. */
function duetsOf(left: PetId, right: PetId, sleepy: boolean, { part }: Hours): Partial<Record<DuetKind, number>> {
  const cats = [left, right].filter((pet) => PET_KIND[pet] === "cat").length;
  if (part === "night") return cats === 2 ? { cuddle: 1 } : {};
  if (part !== "day") return { greet: 2, ...(cats === 2 && sleepy && { cuddle: 12 }) };
  if (cats === 1) return { greet: 2, tease: 4, pass: 2 };
  if (cats === 0) return { greet: 2, pass: 3 };
  return { greet: 2, yarn: 3, ...(sleepy && { cuddle: 12 }) };
}

/** What the pet that came to rest at `nth` does with a neighbour that rests too, and which of the two is on the left. The
 *  last thing is not done again while there is another. */
export function pickDuet(pets: readonly PetId[], rests: readonly (Rest | undefined)[], nth: number, last: DuetKind | undefined, random: Random, hours: Hours = DAY): { kind: DuetKind; left: number } | undefined {
  const open = [nth - 1, nth].flatMap((left) => {
    const [a, b] = [rests[left], rests[left + 1]];
    if (!a || !b || (hours.part !== "night" && (a.asleep || b.asleep))) return [];
    return (Object.entries(duetsOf(pets[left], pets[left + 1], a.sleepy || b.sleepy, hours)) as [DuetKind, number][]).map(([kind, weight]) => ({ kind, left, weight }));
  });
  const others = open.filter(({ kind }) => kind !== last);
  const fresh = others.length ? others : open;
  let at = random() * fresh.reduce((sum, { weight }) => sum + weight, 0);
  const found = fresh.find(({ weight }) => (at -= weight) < 0);
  return found && { kind: found.kind, left: found.left };
}

/** The way back into its own part for a pet that something called away from a duet; none for one that is in it. */
export function wayHome(lane: PetRange, x: number): Step[] {
  const to = clampPet(lane, x);
  if (to === x) return [];
  const ms = Math.round(Math.min((Math.abs(to - x) / DASH) * 1000, 700));
  return [{ pose: "walk", face: to < x ? "left" : "right", x: to, move: ms, ms }];
}
