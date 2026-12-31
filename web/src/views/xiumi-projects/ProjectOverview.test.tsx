// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { t } from "../../i18n";
import { reset } from "../../lib/store";
import { Toasts } from "../../ui/atoms";
import { resetProjects } from "./api";
import { fakeHub, newProject, state, task, type FakeHub } from "./projects.test-fixture";
import { ProjectsWorkspace } from "./ProjectsWorkspace";

vi.mock("../../lib/store", async (original) => {
  const real = await original<typeof import("../../lib/store")>();
  return { ...real, useStore: (select: (s: object) => unknown) => real.useStore((s) => s) && select({ ...real.getState(), machines: [{ id: "m", name: "Mac" }], readOnlySession: false }) };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement, root: Root, hub: FakeHub;

const flush = async () => {
  for (let i = 0; i < 4; i++) await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
};
const all = (css: string) => [...document.querySelectorAll<HTMLElement>(css)];
const click = async (name: string) => {
  const found = all("button, [role=tab]").find((e) => (e.getAttribute("aria-label") ?? e.textContent?.trim()) === name);
  if (!found) throw new Error(`nothing named ${name}`);
  await act(async () => found.click());
  await flush();
};
const choose = async (from: HTMLSelectElement, value: string) => {
  act(() => {
    from.value = value;
    from.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await flush();
};
const pathField = () => document.querySelector<HTMLInputElement>(".xp-inline input")!;
const add = async () => {
  await act(async () => pathField().form?.requestSubmit());
  await flush();
};
const shownRepos = () => all(".xp-repo code").map((e) => e.textContent);
const conflicts = () => document.body.textContent.split(t("xiumi-projects.error_changed")).length - 1;
/** What another window saves; this one is not told. */
const elsewhere = (over: Partial<ReturnType<typeof newProject>>) => {
  hub.state = { ...hub.state, revision: hub.state.revision + 1, projects: [{ ...hub.state.projects[0], ...over }] };
};

beforeEach(async () => {
  vi.useFakeTimers();
  reset();
  resetProjects();
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  hub = fakeHub({
    state: state({ projects: [newProject("p", { repos: [{ machine_id: "m", path: "~/ours" }] })] }),
    tasks: ["a", "b"].flatMap((id) => [task(id), task(`${id}1`, { part_of: id })]),
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<><ProjectsWorkspace id="p" /><Toasts /></>));
  await flush();
  await click(t("xiumi-projects.tab_overview"));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("does not undo a repository added in another window: says so, shows it, and keeps what was typed", async () => {
  expect(shownRepos()).toEqual(["~/ours"]);
  elsewhere({ repos: [{ machine_id: "m", path: "~/ours" }, { machine_id: "m", path: "~/theirs" }] });
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(pathField(), "~/mine");
    pathField().dispatchEvent(new Event("input", { bubbles: true }));
  });
  await add();
  expect(hub.state.projects[0].repos.map((r) => r.path)).toEqual(["~/ours", "~/theirs"]);
  expect(conflicts()).toBe(1);
  expect(shownRepos()).toEqual(["~/ours", "~/theirs"]);
  expect(pathField().value).toBe("~/mine");
  await add();
  expect(hub.state.projects[0].repos.map((r) => r.path)).toEqual(["~/ours", "~/theirs", "~/mine"]);
  expect(shownRepos()).toEqual(["~/ours", "~/theirs", "~/mine"]);
  expect(pathField().value).toBe("");
});

it("does not undo a root task added in another window", async () => {
  elsewhere({ root_todo_ids: ["a"] });
  const roots = all("select").find((e) => e.textContent?.includes(t("xiumi-projects.add_root"))) as HTMLSelectElement;
  await choose(roots, "b");
  expect(hub.state.projects[0].root_todo_ids).toEqual(["a"]);
  expect(conflicts()).toBe(1);
  await choose(roots, "b");
  expect(hub.state.projects[0].root_todo_ids).toEqual(["a", "b"]);
});

it("says, as the task list does, that details it shows may be out of date", async () => {
  const notes = () => all(".xp-overview [role=status]").map((e) => e.textContent);
  hub.state = { ...hub.state, task_meta: { a: { project_id: "p" } } };
  await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
  await flush();
  expect(notes()).toEqual([]);
  hub.refuse = (a) => (/\/tasks\/a$/.test(a.path) ? { status: 503, body: { error: "down" } } : undefined);
  hub.tasks = hub.tasks.map((one) => (one.id === "a" ? { ...one, updated_at: "2026-03-06T09:00:00Z" } : one));
  await act(async () => void (await vi.advanceTimersByTimeAsync(20_000)));
  await flush();
  expect(notes()).toEqual([t("xiumi-projects.details_stale", { count: 1 })]);
  expect(all(".xp-notice")).toEqual([]);
});
