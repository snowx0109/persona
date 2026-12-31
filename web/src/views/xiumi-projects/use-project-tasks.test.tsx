// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskSummary } from "../../features/tasks";
import { todoReadsChanged } from "../../lib/todo-read-changes";
import { fakeHub, task, type Asked, type FakeHub } from "./projects.test-fixture";
import { useProjectTasks, useTaskDetails, type ProjectTasks, type TaskDetails } from "./use-project-tasks";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const POLL = 20_000;
const LIST = "/api/v1/tasks";
const down = { status: 503, body: { error: "down" } };

let root: Root;
let hub: FakeHub;
let read: ProjectTasks;

function Probe() {
  read = useProjectTasks(undefined);
  return null;
}
const titles = () => [...read.tasks.values()].map((one) => one.title).sort();
const asked = (path: string) => hub.asked.filter((one) => one.path === path).length;
const listReads = () => asked(LIST);
const pass = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
/** One second at a time: what a timer sets only runs its effects between two passes. */
const seconds = async (n: number) => {
  for (let i = 0; i < n; i++) await pass(1000);
};
const changed = async (...change: Parameters<typeof todoReadsChanged>) => {
  await act(async () => todoReadsChanged(...change));
  await pass();
};
const failLists = () => { hub.refuse = (a: Asked) => (a.path === LIST ? down : undefined); };

beforeEach(() => {
  vi.useFakeTimers();
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the task list", () => {
  beforeEach(async () => {
    hub = fakeHub({ tasks: [task("t1")] });
    await act(async () => root.render(<Probe />));
    for (let i = 0; i < 4; i++) await pass();
  });

  it("is not read again when a push left its revision unchanged", async () => {
    expect(titles()).toEqual(["Task t1"]);
    const before = listReads();
    expect(before).toBeGreaterThan(0);
    for (let i = 0; i < 5; i++) await changed("detail");
    expect(listReads()).toBe(before);
  });

  it("is not read again when the page read the to-dos again and no task had changed", async () => {
    const before = listReads();
    for (let i = 0; i < 5; i++) await changed();
    await changed({ id: "t1" });
    await pass(POLL);
    expect(listReads()).toBe(before);
    expect(asked("/api/v1/tasks/revision")).toBeGreaterThan(5);
  });

  it("is read at once when the to-dos were read again or one of them was written", async () => {
    const before = listReads();
    hub.tasks = [task("t1", { title: "Renamed" })];
    await changed();
    expect(listReads()).toBeGreaterThan(before);
    expect(titles()).toEqual(["Renamed"]);
    hub.tasks = [task("t1", { title: "Renamed again" })];
    await changed({ id: "t1" });
    expect(titles()).toEqual(["Renamed again"]);
  });

  it("follows a change whose push was lost with the next poll", async () => {
    hub.tasks = [task("t1", { title: "Renamed" })];
    await pass(POLL);
    expect(titles()).toEqual(["Renamed"]);
  });

  it("keeps its rows, marked stale, when a read fails, and tries again by itself", async () => {
    hub.tasks = [task("t1", { title: "Renamed" })];
    failLists();
    await pass(POLL);
    expect(titles()).toEqual(["Task t1"]);
    expect(read).toMatchObject({ stale: true, loading: false });
    expect(read.error).toBeTruthy();
    hub.refuse = undefined;
    await pass(POLL);
    expect(titles()).toEqual(["Renamed"]);
    expect(read).toMatchObject({ stale: false, error: undefined });
  });

  it("waits longer after each failure, however many changes are pushed meanwhile", async () => {
    hub.tasks = [task("t1", { title: "Renamed" })];
    failLists();
    const before = listReads();
    await changed();
    const each = listReads() - before;
    for (let i = 0; i < 20; i++) await changed();
    expect(listReads() - before).toBe(each);
    for (let i = 0; i < 300; i++) {
      await pass(1000);
      if (i % 2) await changed();
    }
    // 5, 10, 20, 40 and then 60 seconds apart
    expect((listReads() - before) / each).toBeLessThanOrEqual(9);
    expect((listReads() - before) / each).toBeGreaterThan(5);
  });

  it("is read when asked for, without a wait and without dropping its rows", async () => {
    failLists();
    hub.tasks = [task("t1", { title: "Renamed" })];
    await changed();
    await act(async () => read.reload());
    await pass();
    expect(titles()).toEqual(["Task t1"]);
    expect(read).toMatchObject({ stale: true, loading: false });
    hub.refuse = undefined;
    await act(async () => read.reload());
    await pass();
    expect(titles()).toEqual(["Renamed"]);
    expect(read.stale).toBe(false);
  });

  it("is read once more for a change that comes while it is being read, and then no more", async () => {
    const before = listReads();
    let answer = () => {};
    hub.hold = (a) => (a.path === LIST && a.query?.includes("active") ? new Promise<void>((go) => { answer = go; }) : undefined);
    hub.tasks = [task("t1", { title: "Second" })];
    await changed();
    hub.tasks = [task("t1", { title: "Third" })];
    await changed();
    hub.hold = undefined;
    answer();
    for (let i = 0; i < 3; i++) await pass();
    expect(titles()).toEqual(["Third"]);
    await changed();
    expect(listReads() - before).toBe(4); // open and finished tasks, twice
  });

  it("does not take a change between its revision and its rows for one it has", async () => {
    // the rows are drawn up before the change, and the push about it is lost
    hub.tasks = [task("t1", { title: "Second" })];
    hub.hold = (a) => {
      if (a.path === LIST && a.query?.includes("active")) hub.tasks = [task("t1", { title: "Third" })];
      return undefined;
    };
    await changed();
    hub.hold = undefined;
    expect(titles()).toEqual(["Second"]);
    await pass(POLL);
    expect(titles()).toEqual(["Third"]);
  });

  it("is still read after a push, and again after a failure, when the hub cannot tell its revision", async () => {
    const no = (a: Asked) => (a.path === "/api/v1/tasks/revision" ? { status: 409, body: { error: "no", code: "task_revision_unavailable" } } : undefined);
    hub.refuse = no;
    hub.tasks = [task("t1", { title: "Second" })];
    await changed();
    expect(titles()).toEqual(["Second"]);
    hub.refuse = (a) => no(a) ?? (a.path === LIST ? down : undefined);
    hub.tasks = [task("t1", { title: "Third" })];
    await changed();
    expect(titles()).toEqual(["Second"]);
    hub.refuse = no;
    await pass(POLL);
    expect(titles()).toEqual(["Third"]);
  });
});

it("reads the finished tasks again when only they failed the first time", async () => {
  hub = fakeHub({ tasks: [task("t1"), task("t2", { phase: "done" })], refuse: (a) => (a.query?.includes("closed") ? down : undefined) });
  await act(async () => root.render(<Probe />));
  for (let i = 0; i < 4; i++) await pass();
  expect(titles()).toEqual(["Task t1"]);
  expect(read.stale).toBe(true);
  hub.refuse = undefined;
  await pass(POLL);
  expect(titles()).toEqual(["Task t1", "Task t2"]);
  expect(read).toMatchObject({ stale: false, filling: false, error: undefined });
});

describe("a finished task deleted elsewhere", () => {
  const done = (id: string, n = 0) => task(id, { phase: "done", updated_at: new Date(Date.UTC(2026, 2, 5) - n * 60_000).toISOString() });
  const start = async (tasks: TaskSummary[]) => {
    hub = fakeHub({ tasks });
    await act(async () => root.render(<Probe />));
    for (let i = 0; i < 6; i++) await pass();
    expect(read.tasks.size).toBe(tasks.length);
    expect(read).toMatchObject({ filling: false, stale: false });
  };
  const closedReads = () => hub.asked.filter((one) => one.path === LIST && one.query?.includes("closed")).length;
  const reload = async () => {
    await act(async () => read.reload());
    for (let i = 0; i < 4; i++) await pass();
  };

  it("goes with the next poll, also when it was the only task", async () => {
    await start([done("t1")]);
    hub.tasks = [];
    await pass(POLL);
    expect(titles()).toEqual([]);
    expect(read).toMatchObject({ stale: false, error: undefined, loading: false });
  });

  it("goes when the list is read by hand, even if the revision did not say so", async () => {
    await start([done("t1"), task("t2")]);
    const same = { status: 200, body: { revision: 'W/"tr-0"' } };
    hub.refuse = (a) => (a.path === "/api/v1/tasks/revision" ? same : undefined);
    hub.tasks = [task("t2")];
    await pass(POLL);
    expect(titles()).toEqual(["Task t1", "Task t2"]);
    await reload();
    expect(titles()).toEqual(["Task t2"]);
  });

  it("goes from past the first page too, without reading every page for each other change", async () => {
    const many = Array.from({ length: 450 }, (_, n) => done(`c${n}`, n));
    await start([task("t1"), ...many]);
    let before = closedReads();
    hub.tasks = [task("t1", { title: "Renamed" }), done("new", -1), ...many];
    await pass(POLL);
    expect(read.tasks.size).toBe(452);
    expect(closedReads() - before).toBe(1);
    before = closedReads();
    hub.tasks = hub.tasks.filter((one) => one.id !== "c449");
    await pass(POLL);
    for (let i = 0; i < 4; i++) await pass();
    expect(read.tasks.has("c449")).toBe(false);
    expect(read.tasks.size).toBe(451);
    before = closedReads();
    await act(async () => read.refresh());
    for (let i = 0; i < 4; i++) await pass();
    expect(closedReads() - before).toBe(1);
    before = closedReads();
    await reload();
    expect(closedReads() - before).toBe(3);
  });

  it("goes when it was finished here and never read back as finished", async () => {
    await start([task("t1"), task("t2")]);
    act(() => read.patch("t1", { phase: "done" }));
    hub.tasks = [task("t2")];
    await pass(POLL);
    expect(titles()).toEqual(["Task t2"]);
  });

  it.each(["active", "closed"])("stays, marked stale, while the %s tasks cannot be read", async (part) => {
    await start([done("t1"), task("t2"), task("t3")]);
    hub.refuse = (a) => (a.path === LIST && a.query?.includes(part) ? down : undefined);
    // t2 was finished meanwhile: it is in neither half that is still known
    hub.tasks = [{ ...done("t2"), title: "Task t2" }, task("t3")];
    await pass(POLL);
    expect(titles()).toEqual(["Task t1", "Task t2", "Task t3"]);
    expect(read).toMatchObject({ stale: true });
    await reload();
    expect(titles()).toEqual(["Task t1", "Task t2", "Task t3"]);
    expect(read).toMatchObject({ stale: true, loading: false, filling: false });
    expect(read.error).toBeTruthy();
    hub.refuse = undefined;
    await reload();
    expect(titles()).toEqual(["Task t2", "Task t3"]);
    expect(read).toMatchObject({ stale: false, error: undefined });
  });
});

describe("the tasks' details", () => {
  const PATH = "/api/v1/tasks/t1";
  let shown: TaskDetails;
  function Details({ tasks }: { tasks: readonly TaskSummary[] }) {
    shown = useTaskDetails(tasks, true);
    return null;
  }
  const show = async (updated_at: string, title: string) => {
    hub.tasks = [task("t1", { title, updated_at })];
    await act(async () => root.render(<Details tasks={hub.tasks} />));
    await pass();
  };
  const title = () => shown.details.get("t1")?.task.title;

  beforeEach(async () => {
    hub = fakeHub();
    await show("2026-03-05T09:00:00Z", "First");
  });

  it("stay, marked stale, when reading the newer ones fails, and are read again after a wait", async () => {
    expect(title()).toBe("First");
    hub.refuse = (a) => (a.path === PATH ? down : undefined);
    const before = asked(PATH);
    await show("2026-03-06T09:00:00Z", "Second");
    expect(title()).toBe("First");
    expect(shown).toMatchObject({ stale: 1, failed: 0, left: 0 });
    expect(asked(PATH)).toBe(before + 1);
    await seconds(5);
    expect(asked(PATH)).toBe(before + 1);
    await seconds(300); // after 10, 20, 40, 80 and 120 seconds
    expect(asked(PATH)).toBeGreaterThan(before + 3);
    expect(asked(PATH)).toBeLessThanOrEqual(before + 6);
    hub.refuse = undefined;
    await seconds(121);
    expect(title()).toBe("Second");
    expect(shown).toMatchObject({ stale: 0, failed: 0, left: 0 });
    const read = asked(PATH);
    await seconds(300);
    expect(asked(PATH)).toBe(read);
  });

  it("are counted as failed when there is nothing older, until a later try brings them", async () => {
    hub.refuse = (a) => (a.path === "/api/v1/tasks/t2" ? down : undefined);
    hub.tasks = [task("t1"), task("t2")];
    await act(async () => root.render(<Details tasks={hub.tasks} />));
    await pass();
    expect(shown).toMatchObject({ failed: 1, stale: 0 });
    hub.refuse = undefined;
    await seconds(11);
    expect(shown).toMatchObject({ failed: 0, stale: 0, left: 0 });
    expect(shown.details.has("t2")).toBe(true);
  });

  it("are read again only after the wait, however often the list changes meanwhile", async () => {
    hub.refuse = (a) => (a.path === PATH ? down : undefined);
    await show("2026-03-06T09:00:00Z", "Second");
    const before = asked(PATH);
    for (let n = 0; n < 5; n++) {
      const tasks = [...hub.tasks, task("other", { updated_at: `2026-03-07T09:00:0${n}Z` })];
      await act(async () => root.render(<Details tasks={tasks} />));
      await pass();
    }
    expect(asked(PATH)).toBe(before);
    hub.refuse = undefined;
    await seconds(11);
    expect(asked(PATH)).toBe(before + 1);
    expect(title()).toBe("Second");
  });
});
