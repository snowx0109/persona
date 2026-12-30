// The floors of the loft as one long way for its pets: from between the desks round the sofa's rug to the foot of the
// stairs, up them and over the lead's rug. The pets' engine (views/xiumi) plans on a straight line; here each px of that
// line is a place in the picture. Pure, so that it can be tested without a page.
import { PET, type Face, type PetRange, type Step } from "../xiumi/pet-play";
import manifest from "./assets/manifest.json";

/** The pets' own layer, in the px their engine plans in; it is scaled to the picture's size as a whole. */
export const LAYER = { width: 540, height: (540 * manifest.canvas.height) / manifest.canvas.width } as const;

/** A place on the way: percentages of the picture, and how far up and down the floor is free there. */
export interface Spot { x: number; y: number; free: number }
interface Stop extends Spot { s: number }

const stops = (places: readonly (readonly [x: number, y: number, free: number])[]): Stop[] => {
  let s = 0;
  return places.map(([x, y, free], i) => {
    const before = places[i - 1];
    // the longer of the two, so that two pets side by side on a slope still stand a pet's width apart
    if (before) s += Math.max((Math.abs(x - before[0]) / 100) * LAYER.width, (Math.abs(y - before[1]) / 100) * LAYER.height);
    return { x, y, free, s };
  });
};

const DOWNSTAIRS = [
  [46.5, 73.8, 0.6], [41.5, 79, 0.8], [42.2, 87, 0.8], [47, 91, 2.2], [58, 90.4, 2.6], [66, 88.4, 2.5], [78, 83.2, 2.8], [87.5, 79.8, 1.6],
] as const;
const STAIRS = [[82, 75.6, 0], [79.6, 71, 0], [82, 66.8, 0], [85, 61.6, 0], [81.6, 54.4, 0], [74.6, 43.8, 0], [68.6, 36.8, 0], [63, 37, 0], [59, 39.2, 0]] as const;
const UPSTAIRS = [[56, 40.6, 0.3], [48.4, 44.2, 0.5], [44, 46.2, 0.7], [38, 46.9, 1.1], [32, 45, 1.1], [28.6, 43, 0.8]] as const;

const WAY = stops([...DOWNSTAIRS, ...STAIRS, ...UPSTAIRS]);
const FOOT = DOWNSTAIRS.length - 1;
const LANDING = FOOT + STAIRS.length + 1;
const HALF = PET / 2;
const GAP = 12; // px between two pets' parts, as on the header (pet-play.ts LANE_GAP)
const CROSS = 64; // px a second to somewhere else in the house
const TURN = 1; // % sideways under which a stretch of the way has no direction of its own

/** Each floor, in the engine's px: a pet's place there is its left edge. */
export const LOWER: PetRange = { left: WAY[0].s - HALF, right: WAY[FOOT].s + HALF, roams: true };
export const UPPER: PetRange = { left: WAY[LANDING].s - HALF, right: WAY[WAY.length - 1].s + HALF, roams: true };
export const HOUSE: PetRange = { left: LOWER.left, right: UPPER.right, roams: true };
/** As many pets as the lower floor holds; one more is upstairs. */
export const DOWN_MOST = 3;

const clamp = (value: number, least: number, most: number) => Math.max(least, Math.min(most, value));

function stretch(s: number): number {
  const next = WAY.findIndex((stop) => stop.s >= s);
  return next < 0 ? WAY.length - 2 : Math.max(0, next - 1);
}

/** Where `s` px along the way is, and how far up and down from it the floor is `free`. */
export function spot(s: number): Spot {
  const i = stretch(s);
  const [a, b] = [WAY[i], WAY[i + 1]];
  const at = clamp((s - a.s) / (b.s - a.s), 0, 1);
  const mix = (from: number, to: number) => from + (to - from) * at;
  return { x: mix(a.x, b.x), y: mix(a.y, b.y), free: mix(a.free, b.free) };
}

/** Where a pet is on the way through the house: `s` its middle, `off` how far down the picture from the way itself. */
export interface Stand { s: number; off: number }

const within = (off: number, { free }: Spot) => clamp(off, -free, free);

/** The place of a stand in the picture, never further from the way than the floor is free there. */
export function foot({ s, off }: Stand): { x: number; y: number } {
  const on = spot(s);
  return { x: on.x, y: on.y + within(off, on) };
}

/** How far from the way a pet stands at `to` during a duet around `meet`: on the way there as near to the height of the
 *  meeting as its own floor lets it, there as it came, and on the way back on the way itself. */
export function duetOff(from: Stand, to: number, meet: number): number {
  const on = spot(to);
  const nearer = Math.abs(to - meet) - Math.abs(from.s - meet);
  return nearer < 0 ? within(spot(meet).y - on.y, on) : nearer > 0 ? 0 : within(from.off, on);
}

/** Which way on the screen a pet goes that goes on along the way at `s`: the way turns back on itself. */
export function along(s: number): Face {
  for (let i = stretch(s); i < WAY.length - 1; i++) {
    const across = WAY[i + 1].x - WAY[i].x;
    if (Math.abs(across) >= TURN) return across < 0 ? "left" : "right";
  }
  return "left";
}

/** The bends between two places on the way, with how much of the walk is done at each, both ends included. */
export function bends(from: number, to: number): { s: number; at: number }[] {
  const far = Math.abs(to - from);
  if (!far) return [{ s: to, at: 1 }];
  const within = WAY.filter(({ s }) => s > Math.min(from, to) && s < Math.max(from, to)).map(({ s }) => ({ s, at: Math.abs(s - from) / far }));
  return [{ s: from, at: 0 }, ...(to < from ? within.reverse() : within), { s: to, at: 1 }];
}

/** Each pet's own part of the house, in the order they live along the way; with `up` the last one's is upstairs. */
export function rooms(count: number, up: boolean): PetRange[] {
  const down = up ? count - 1 : count;
  const each = (LOWER.right - LOWER.left + GAP) / Math.max(1, down);
  return [
    ...Array.from({ length: down }, (_, i) => ({
      left: Math.ceil(LOWER.left + i * each), right: Math.floor(LOWER.left + (i + 1) * each - GAP), roams: true,
    })),
    ...(up ? [UPPER] : []),
  ];
}

/** The walk of a pet at `x` to its part of the house, if it is elsewhere: a leg for each time the way turns back. */
export function crossing(room: PetRange, x: number): Step[] {
  const to = clamp(x, room.left, room.right - PET);
  if (to === x) return [];
  const face: Face = to < x ? "left" : "right";
  const ends = bends(x + HALF, to + HALF).slice(1).map(({ s }) => s);
  const legs = ends.filter((s, i) => i === ends.length - 1 || along(s - 1) !== along(s + 1));
  let from = x + HALF;
  return legs.map((s) => {
    const ms = Math.max(1, Math.round((Math.abs(s - from) / CROSS) * 1000));
    from = s;
    return { pose: "walk", face, x: s - HALF, move: ms, ms };
  });
}

/** What stands on the floor in front of who passes behind it, cut out of the picture itself: its outline and how far down
 *  the picture its foot is, both in percent. */
export const PROPS: readonly { name: string; foot: number; outline: string }[] = [
  {
    name: "plants", foot: 88.3,
    outline: "23.6% 78%,25% 75.8%,28% 74.4%,31.5% 75.2%,33.4% 77%,34.4% 79.2%,33.4% 81%,35% 81%,36.4% 81.2%,38.4% 84%,38.2% 87%,36.8% 88.3%,34% 88.2%,33% 90.4%,31% 90.6%,30.4% 87.4%,26.6% 86.8%,25.4% 83.4%,23.6% 81.6%",
  },
  {
    name: "table", foot: 87.6,
    outline: "45.2% 80%,47% 78.2%,49% 76%,52.4% 77.6%,55.4% 80%,55.9% 81.8%,55.2% 83%,55.4% 85.4%,54.2% 85.6%,53.4% 83.8%,51.8% 84.2%,51.6% 87.6%,50.2% 87.6%,50.2% 84%,47.6% 83.6%,47% 85.6%,45.8% 85.4%,46.4% 82.8%",
  },
  {
    name: "monstera", foot: 76.4,
    outline: "83.6% 65%,86% 64%,89% 62.6%,93.4% 64%,93.6% 71.6%,91.6% 72.6%,90.6% 76%,88.6% 76.6%,86% 75.8%,85.2% 72.8%,84.6% 70%,83.8% 68.6%",
  },
  // the panes' frame: who walks in the office is seen through the glass
  { name: "post", foot: 47, outline: "46.1% 24%,47.4% 23.6%,47.4% 45.2%,54.5% 42%,54.5% 20%,55.5% 19.6%,55.5% 41.6%,63% 38.1%,63% 16%,64% 16%,64% 38.4%,46.1% 46.4%" },
];
