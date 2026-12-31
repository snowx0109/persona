// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { editProject, editTaskMeta, placeOf, readProjects, resetProjects, setPrefs, useProjects } from "./api";
import { fakeHub, newProject, state, writes, type Asked, type FakeHub } from "./projects.test-fixture";
import type { ProjectsState } from "./types";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let shown: ProjectsState | undefined;
function Show() {
  shown = useProjects().state;
  return null;
}
const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(600)));
const start = async () => {
  act(() => root.render(createElement(Show)));
  await settle();
};

const add = (path: string) => editProject("p", (now) => ({ repos: [...now.repos, { machine_id: "m", path }] }));
const paths = (hub: FakeHub) => hub.state.projects[0].repos.map((r) => r.path);
const otherWindowAdds = (hub: FakeHub, path: string) => {
  const [first, ...rest] = hub.state.projects;
  hub.state = { ...hub.state, revision: hub.state.revision + 1, projects: [{ ...first, repos: [...first.repos, { machine_id: "m", path }] }, ...rest] };
};

/** Lets the answers to writes out one at a time. */
function gate() {
  const waiting: { asked: Asked; go: () => void }[] = [];
  return {
    waiting,
    hold: (asked: Asked) => (asked.method === "GET" ? undefined : new Promise<void>((go) => waiting.push({ asked, go }))),
    next: async (at = 0) => {
      waiting.splice(at, 1)[0].go();
      await settle();
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  resetProjects();
  root = createRoot(document.createElement("div"));
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("writes to one object", () => {
  it("wait for each other, and show every step meanwhile", async () => {
    const { hold, waiting, next } = gate();
    const hub = fakeHub({ hold });
    await start();
    act(() => {
      void editTaskMeta("a", { start_date: "2026-03-01" });
      void editTaskMeta("a", { start_date: "2026-03-02" });
      void editTaskMeta("b", { start_date: "2026-03-09" });
    });
    await settle();
    expect(waiting.map((w) => w.asked.path.split("/").at(-2))).toEqual(["a", "b"]); // another task does not wait
    await next();
    expect(shown?.task_meta.a.start_date).toBe("2026-03-02"); // the first answer does not take the second step back
    expect(writes(hub).at(-1)).toContain("2026-03-02");
    await next(1);
    await next();
    expect(hub.state.task_meta.a.start_date).toBe("2026-03-02");
    expect(shown?.task_meta).toMatchObject({ a: { start_date: "2026-03-02" }, b: { start_date: "2026-03-09" } });
  });

  it("make each change from the answer before it", async () => {
    const { hold, next } = gate();
    const hub = fakeHub({ state: state({ projects: [newProject("p")] }), hold });
    await start();
    void add("~/one");
    void add("~/two");
    await settle();
    await next();
    await next();
    expect(paths(hub)).toEqual(["~/one", "~/two"]);
  });

  it("are not refused for what this window wrote itself, even when the answer to that was lost", async () => {
    const hub = fakeHub({ state: state({ projects: [newProject("p")] }) });
    hub.hold = (a) => (a.method === "PATCH" && !JSON.stringify(a.body).includes("~/two") ? Promise.reject(new TypeError("network")) : undefined);
    await start();
    const one = expect(add("~/one")).rejects.toThrow();
    const two = add("~/two");
    await settle();
    await one;
    await two;
    expect(paths(hub)).toEqual(["~/one", "~/two"]);
  });

  it("make the next change from the current lists after another window's change refused one", async () => {
    const hub = fakeHub({ state: state({ projects: [newProject("p")] }) });
    await start();
    otherWindowAdds(hub, "~/theirs");
    const one = expect(add("~/one")).rejects.toMatchObject({ status: 409 });
    const two = add("~/two");
    await settle();
    await one;
    await two;
    expect(paths(hub)).toEqual(["~/theirs", "~/two"]);
    expect(shown?.projects[0].repos.map((r) => r.path)).toEqual(["~/theirs", "~/two"]);
  });

  it("are not refused when another window changed something else", async () => {
    const hub = fakeHub({ state: state({ projects: [newProject("p"), newProject("q")] }) });
    await start();
    hub.state = { ...hub.state, revision: 9, view_prefs: { layout: "table" }, projects: [{ ...hub.state.projects[0], name: "Renamed" }, newProject("q", { repos: [{ machine_id: "m", path: "~/q" }] })] };
    void add("~/one");
    await settle();
    expect(hub.state.projects[0]).toMatchObject({ name: "Renamed", repos: [{ path: "~/one" }] });
    expect(writes(hub).at(-1)).toContain("expected_lists_revision");
  });

  it("carry nothing an older hub does not know", async () => {
    const hub = fakeHub({ state: state({ projects: [newProject("p")] }), old: true });
    await start();
    void add("~/one");
    await settle();
    expect(paths(hub)).toEqual(["~/one"]);
  });

  it("go on after one of them was refused", async () => {
    const hub = fakeHub({ refuse: (a) => (a.body?.start_date === "bad" ? { status: 400, body: { error: "no", code: "invalid_request" } } : undefined) });
    await start();
    let refused: Promise<unknown> = Promise.resolve();
    act(() => {
      refused = expect(editTaskMeta("a", { start_date: "bad", due_date: "bad" })).rejects.toThrow();
      void editTaskMeta("a", { start_date: "2026-03-02" });
    });
    await settle();
    await refused;
    expect(hub.state.task_meta.a).toEqual({ start_date: "2026-03-02" });
    expect(shown?.task_meta.a).toEqual({ start_date: "2026-03-02" });
  });
});

describe("answers with an older state", () => {
  it("are dropped when they were only overtaken", async () => {
    const { hold, next } = gate();
    fakeHub({ hold });
    await start();
    void editTaskMeta("a", { start_date: "2026-03-01" });
    void editTaskMeta("b", { start_date: "2026-03-02" });
    await settle();
    await next(1);
    await next();
    expect(shown?.revision).toBe(3);
    expect(Object.keys(shown?.task_meta ?? {}).sort()).toEqual(["a", "b"]);
  });

  it("are taken in the read after a refused write, when the hub went back to an earlier file", async () => {
    const hub = fakeHub({ state: state({ revision: 40, projects: [newProject("p"), newProject("q")] }) });
    await start();
    hub.state = state({ revision: 7, projects: [newProject("q")] });
    hub.refuse = (a) => (a.method === "PATCH" ? { status: 404, body: { error: "gone", code: "not_found" } } : undefined);
    const refused = expect(editProject("p", { name: "New" })).rejects.toThrow();
    await settle();
    await refused;
    expect(shown?.revision).toBe(7);
    expect(shown?.projects.map((p) => p.id)).toEqual(["q"]);
    hub.refuse = undefined;
    void editProject("q", { name: "Newer" });
    await settle();
    expect(shown?.projects[0].name).toBe("Newer");
  });
});

it("keeps a view choice while its write is under way and when it is refused", async () => {
  const { hold, waiting, next } = gate();
  const hub = fakeHub({ hold });
  await start();
  act(() => setPrefs({ sort_desc: false }));
  await settle();
  expect(waiting).toHaveLength(1);
  await act(async () => void (await readProjects()));
  expect(shown?.view_prefs.sort_desc).toBe(false);
  await next();
  expect(shown?.view_prefs).toEqual({ sort_desc: false });
  hub.hold = undefined;
  hub.refuse = (a) => (a.method === "PUT" ? { status: 500, body: { error: "disk" } } : undefined);
  act(() => setPrefs({ layout: "table" }));
  await settle();
  expect(shown?.view_prefs).toEqual({ sort_desc: false, layout: "table" });
});

it("counts a project's place among those beside it", async () => {
  fakeHub({ state: state({ projects: [newProject("a", { order: 1 }), newProject("b"), newProject("c", { folder_id: "f" })] }) });
  await start();
  expect([placeOf("projects", "a"), placeOf("projects", "b"), placeOf("projects", "c")]).toEqual([1, 0, 0]);
});
