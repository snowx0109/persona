/** A `Math.random` that gives the same numbers for the same seed. */
export function dice(seed: number) {
  let n = seed;
  return () => (n = (n * 16807) % 2147483647) / 2147483647;
}
