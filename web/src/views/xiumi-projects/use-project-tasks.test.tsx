// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { todoReadsChanged } from "../../lib/todo-read-changes";
import { fakeHub, task, type FakeHub } from "./projects.test-fixture";
import { useProjectTasks } from "./use-project-tasks";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let hub: FakeHub;
let titles: string[] = [];

function Probe() {
  titles = [...useProjectTasks(undefined).tasks.values()].map((one) => one.title);
  return null;
}
const listReads = () => hub.asked.filter((one) => one.path === "/api/v1/tasks").length;
const changed = async (...change: Parameters<typeof todoReadsChanged>) => {
  await act(async () => todoReadsChanged(...change));
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
};

beforeEach(async () => {
  vi.useFakeTimers();
  hub = fakeHub({ tasks: [task("t1")] });
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe />));
  for (let i = 0; i < 4; i++) await act(async () => { await vi.advanceTimersByTimeAsync(0); });
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("does not read the tasks again when a push left their revision unchanged", async () => {
  expect(titles).toEqual(["Task t1"]);
  const before = listReads();
  expect(before).toBeGreaterThan(0);
  for (let i = 0; i < 5; i++) await changed("detail");
  expect(listReads()).toBe(before);
});

it("reads the tasks at once when the list was read again or one of them was written", async () => {
  const before = listReads();
  hub.tasks = [task("t1", { title: "Renamed" })];
  await changed();
  expect(listReads()).toBeGreaterThan(before);
  expect(titles).toEqual(["Renamed"]);
  hub.tasks = [task("t1", { title: "Renamed again" })];
  await changed({ id: "t1" });
  expect(titles).toEqual(["Renamed again"]);
});
