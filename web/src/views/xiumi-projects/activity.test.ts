import { expect, it } from "vitest";
import type { TaskDetailsResponse, TaskTimeline } from "../../features/tasks";
import { eventsOf, merged } from "./activity";
import { task } from "./projects.test-fixture";

const timeline = (...events: [string, string][]) => ({ events: events.map(([kind, at]) => ({ kind, at })) }) as unknown as TaskTimeline;

it("tells creation, state changes, Agents sent, reviews and blocks, newest first", () => {
  const waiting = task("a", { phase: "waiting", wait: { since: "2026-03-06T00:00:00Z", blocked_by: [{ id: "b", title: "The other one" }] } });
  const details = {
    task: {
      agents: [{ machine_id: "m1", session_id: "s1", linked_at: "2026-03-03T00:00:00Z" }],
      supervision: { reviews: [{ verdict: "rework", at: "2026-03-05T00:00:00Z", note: "Add a test" }] },
    },
  } as unknown as TaskDetailsResponse;
  const events = merged(eventsOf(waiting, timeline(["created", "2026-03-02T00:00:00Z"], ["started", "2026-03-04T00:00:00Z"], ["something_new", "2026-03-04T00:00:00Z"]), details), undefined);
  expect(events.map((e) => [e.kind, e.machine ?? e.note])).toEqual([
    ["blocked", "The other one"],
    ["review_rework", "Add a test"],
    ["started", undefined],
    ["dispatched", "m1"],
    ["created", undefined],
  ]);
});

it("falls back to the task's own times when its timeline cannot be read", () => {
  const closed = task("a", { phase: "done", created_at: "2026-03-01T00:00:00Z", done_at: "2026-03-04T00:00:00Z" });
  expect(eventsOf(closed, undefined, undefined).map((e) => e.kind)).toEqual(["created", "closed"]);
  expect(eventsOf({ ...closed, phase: "cancelled", done_at: undefined, cancelled_at: "2026-03-04T00:00:00Z" }, undefined, undefined).map((e) => e.kind)).toEqual(["created", "cancelled"]);
});

it("holds back what is older than the tasks not read yet", () => {
  const events = eventsOf(task("a"), timeline(["created", "2026-03-02T00:00:00Z"], ["closed", "2026-03-04T00:00:00Z"]), undefined);
  expect(merged(events, "2026-03-03T00:00:00Z").map((e) => e.kind)).toEqual(["closed"]);
});
