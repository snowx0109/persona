import { describe, expect, it } from "vitest";
import { addDays, dependenciesOf, dragged, isDay, linkPath, rangeOf, spanOf, ticksOf } from "./schedule";
import { task } from "./projects.test-fixture";

const today = "2026-03-10";

it("counts days over a change of the clocks and the end of a month", () => {
  expect(addDays("2026-02-28", 1)).toBe("2026-03-01");
  expect(addDays("2026-03-28", 2)).toBe("2026-03-30");
  expect([isDay("2026-03-01"), isDay("2026-13-01"), isDay("03/01"), isDay(undefined)]).toEqual([true, false, false, false]);
});

describe("when a task runs", () => {
  const at = (over: Record<string, unknown>, meta = {}) => spanOf({ task: task("a", { created_at: "2026-03-02T12:00:00", ...over }), meta }, today);
  it("takes the dates set by hand before the task's own", () => {
    expect(at({ due_at: "2026-03-20T12:00:00" }, { start_date: "2026-03-04", due_date: "2026-03-06" })).toEqual({ start: "2026-03-04", end: "2026-03-06" });
  });
  it("works them out from the creation, the due time and the end", () => {
    expect(at({ due_at: "2026-03-20T12:00:00" })).toEqual({ start: "2026-03-02", end: "2026-03-20" });
    expect(at({ done_at: "2026-03-05T12:00:00" })).toEqual({ start: "2026-03-02", end: "2026-03-05" });
    expect(at({})).toEqual({ start: "2026-03-02", end: today });
  });
  it("keeps the date set by hand when the two are the wrong way round", () => {
    expect(at({}, { due_date: "2026-03-01" })).toEqual({ start: "2026-03-01", end: "2026-03-01" });
    expect(at({}, { start_date: "2026-03-15" })).toEqual({ start: "2026-03-15", end: "2026-03-15" });
  });
});

describe("dragging a bar", () => {
  const span = { start: "2026-03-04", end: "2026-03-06" };
  it("moves both dates, or one edge up to the other", () => {
    expect(dragged(span, "move", 3).edit).toEqual({ start_date: "2026-03-07", due_date: "2026-03-09" });
    expect(dragged(span, "start", 9).span).toEqual({ start: "2026-03-06", end: "2026-03-06" });
    expect(dragged(span, "end", -9).edit).toEqual({ start_date: "2026-03-04", due_date: "2026-03-04" });
  });
});

describe("the chart's days", () => {
  it("covers every bar and today", () => {
    const range = rangeOf([{ start: "2026-03-01", end: "2026-03-30" }], today, "day");
    expect(range.from).toBe("2026-02-26");
    expect(addDays(range.from, range.days - 1)).toBe("2026-04-13");
  });
  it("stays bounded and keeps today in it", () => {
    const range = rangeOf([{ start: "2001-01-01", end: "2090-01-01" }], today, "day");
    expect(range.days).toBe(180);
    expect(range.from < today && today < addDays(range.from, range.days)).toBe(true);
  });
  it("draws every day, or every Monday", () => {
    expect(ticksOf("2026-03-06", 5, "day").map((x) => [x.day, x.major])).toEqual([["2026-03-06", false], ["2026-03-07", false], ["2026-03-08", false], ["2026-03-09", true], ["2026-03-10", false]]);
    expect(ticksOf("2026-03-01", 14, "week").map((x) => [x.day, x.at, x.major])).toEqual([["2026-03-02", 1, true], ["2026-03-09", 8, false]]);
  });
});

it("draws each dependency between two drawn tasks once", () => {
  const tasks = [task("a"), task("b", { wait: { blocked_by: [{ id: "a", title: "A" }, { id: "gone", title: "?" }] } })];
  expect(dependenciesOf(tasks, new Map([["a", ["b", "a", "gone"]]]))).toEqual([{ from: "a", to: "b" }]);
  expect(linkPath(0, 10, 40, 30)).toBe("M0 10H8V30H40");
  expect(linkPath(40, 10, 20, 30)).toBe("M40 10H48V20H12V30H20");
});
