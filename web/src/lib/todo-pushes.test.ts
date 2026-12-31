// The Core revision says nothing about personal items, so an unchanged one still owes a complete read. These cases pin
// how often that read happens while the hub keeps pushing, and that a changed revision never waits for it.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { api } from "./api";
import { push, reset } from "./todo-pushes";

let revision = 1;
let kept = 1;
let reads: number[] = [];
let details = 0;
let inFront = true;

const pushed = () => push([
  () => `r${kept}`,
  async () => { reads.push(Date.now()); kept = revision; },
  () => inFront,
  (async (_path: string, opts: { headers: Record<string, string>; onResponse: (headers: undefined, status: number) => void }) => {
    opts.onResponse(undefined, opts.headers["If-None-Match"] === `r${revision}` ? 304 : 200);
  }) as unknown as typeof api,
  () => { details++; },
  () => "/tasks/revision",
  () => false,
]);
/** The hub pushes twice a second for `ms`. */
const busy = async (ms: number) => {
  for (let t = 0; t < ms; t += 500) {
    pushed();
    await vi.advanceTimersByTimeAsync(500);
  }
};

beforeEach(() => {
  vi.useFakeTimers();
  revision = kept = 1;
  reads = [];
  details = 0;
  inFront = true;
});
afterEach(() => {
  reset();
  vi.useRealTimers();
});

it("spaces complete reads at least ten seconds apart while the revision stays the same", async () => {
  await busy(60_000);
  expect(reads.length).toBeGreaterThanOrEqual(4); // personal items are still followed
  expect(reads.length).toBeLessThanOrEqual(6);
  const gaps = reads.slice(1).map((at, i) => at - reads[i]!);
  expect(Math.min(...gaps)).toBeGreaterThanOrEqual(10_000);
  expect(Math.max(...gaps)).toBeLessThanOrEqual(15_000);
});

it("reads promptly once the revision changes, however recent the last unchanged check", async () => {
  await busy(5000);
  expect(reads).toHaveLength(1);
  const changedAt = Date.now();
  revision++;
  await busy(3000);
  expect(reads).toHaveLength(2);
  expect(reads[1]! - changedAt).toBeLessThanOrEqual(2200);
});

it("reads once more after the last push of an unchanged burst, so a personal change is not lost", async () => {
  await busy(3000);
  expect(reads).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(15_000);
  expect(reads).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(reads).toHaveLength(2);
});

it("tells open details about a push whose complete read is put off", async () => {
  await busy(1000);
  const before = details;
  await busy(3000);
  expect(reads).toHaveLength(1);
  expect(details).toBeGreaterThan(before);
});

it("drops a put-off read on reset and leaves it to visibility while hidden", async () => {
  await busy(3000);
  reset();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(reads).toHaveLength(1);

  await busy(3000);
  const before = reads.length;
  inFront = false;
  await vi.advanceTimersByTimeAsync(30_000);
  expect(reads).toHaveLength(before);
  inFront = true;
  pushed();
  await vi.advanceTimersByTimeAsync(300);
  expect(reads).toHaveLength(before + 1);
});
