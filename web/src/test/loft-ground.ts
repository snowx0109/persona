/** The ground floor's outline in the dispatch theater's picture (assets/room-empty.webp), read from its alpha: for each
 *  height, in % of the picture, where it begins and ends. */
const GROUND = [
  [70, 3.4, 96.9], [72, 2.4, 97.5], [74, 2.5, 97.6], [76, 2.4, 97.5], [78, 3.2, 96.6], [80, 5.1, 94.4], [82, 8.6, 90.9], [84, 12.8, 86.6],
  [86, 16.6, 82.5], [88, 21.3, 78.2], [90, 25.4, 74.2], [92, 29.7, 69.9], [94, 33.8, 65.8], [96, 38.7, 61.3],
] as const;
/** What a pet's paws need on both sides of its middle, in % of the picture. */
const PAWS = 3;

/** Whether a pet whose middle is there stands on the picture and not beside it. */
export function onGround({ x, y }: { x: number; y: number }): boolean {
  if (y < GROUND[0][0]) return y > 30 && x - PAWS > 10.9 && x + PAWS < 93.8;
  const at = GROUND.findIndex(([height]) => height >= y);
  if (at < 0) return false;
  const [below, above] = [GROUND[at], GROUND[Math.max(0, at - 1)]];
  const part = below === above ? 0 : (y - above[0]) / (below[0] - above[0]);
  const mix = (side: 1 | 2) => above[side] + (below[side] - above[side]) * part;
  return x - PAWS >= mix(1) && x + PAWS <= mix(2);
}
