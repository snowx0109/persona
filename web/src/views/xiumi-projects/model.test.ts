import { describe, expect, it } from "vitest";
import { bucketsOf, isWithin, matches, NO_FILTERS, phaseMove, progressOf, projectResolver, sortRows, treeOf, type Row } from "./model";
import { newProject, state, task } from "./projects.test-fixture";

const row = (id: string, over: Record<string, unknown> = {}, more: Partial<Row> = {}): Row => ({ task: task(id, over), project: undefined, meta: {}, ...more });
const ids = (rows: readonly Row[]) => rows.map((r) => r.task.id).join("");

describe("which project a task is in", () => {
  const resolve = (s: Parameters<typeof state>[0], ...tasks: ReturnType<typeof task>[]) => {
    const find = projectResolver(state(s), new Map(tasks.map((x) => [x.id as string, x])));
    return tasks.map(find);
  };
  it("takes the project set by hand before the parent's, and the parent's before the direction's", () => {
    const projects = [newProject("hand"), newProject("root", { root_todo_ids: ["top"] }), newProject("dir", { direction_id: "d1" })];
    const tasks = [
      task("top", { effective_direction_id: "d1" }),
      task("mid", { part_of: "top" }),
      task("leaf", { part_of: "mid", effective_direction_id: "d1" }),
      task("set", { part_of: "mid", effective_direction_id: "d1" }),
      task("led", { effective_direction_id: "d1" }),
      task("none"),
    ];
    expect(resolve({ projects, task_meta: { set: { project_id: "hand" } } }, ...tasks)).toEqual(["root", "root", "root", "hand", "dir", undefined]);
  });
  it("reads the direction from the supervisor and the origin too", () => {
    expect(resolve({ projects: [newProject("p", { direction_id: "d1" })] }, task("a", { supervisor: "d1" }), task("b", { origin: "d1" }), task("c", { origin: "d2" }))).toEqual(["p", "p", undefined]);
  });
  it("keeps a task out of every project when that was chosen, and ignores a project that is gone", () => {
    const projects = [newProject("p", { direction_id: "d1" })];
    expect(resolve({ projects, task_meta: { a: { project_id: "-" }, b: { project_id: "gone" } } }, task("a", { supervisor: "d1" }), task("b", { supervisor: "d1" }))).toEqual([undefined, "p"]);
  });
  it("ends on parents that go round in a circle or are not known", () => {
    expect(resolve({ projects: [newProject("p", { root_todo_ids: ["z"] })] }, task("a", { part_of: "b" }), task("b", { part_of: "a" }), task("c", { part_of: "missing" }))).toEqual([undefined, undefined, undefined]);
  });
  it("prefers a project in use to an archived one with the same direction", () => {
    const projects = [newProject("old", { direction_id: "d1", archived_at: "2026-01-01T00:00:00Z" }), newProject("new", { direction_id: "d1", order: 1 })];
    expect(resolve({ projects }, task("a", { supervisor: "d1" }))).toEqual(["new"]);
  });
});

describe("progress", () => {
  it("rounds down and leaves cancelled tasks out", () => {
    const at = progressOf([task("a", { phase: "done" }), task("b", { phase: "done" }), task("c", { phase: "working" }), task("d", { phase: "cancelled" })]);
    expect(at).toMatchObject({ total: 4, done: 2, cancelled: 1, percent: 66 });
  });
  it("is 0 % with nothing to count", () => {
    expect(progressOf([]).percent).toBe(0);
    expect(progressOf([task("a", { phase: "cancelled" })]).percent).toBe(0);
  });
});

describe("the tree", () => {
  const folders = [
    { id: "b", name: "B", order: 1 },
    { id: "a", name: "A", order: 0 },
    { id: "in", name: "In", parent_id: "a", order: 0 },
  ];
  it("nests folders in order, lifts pinned projects and hides archived ones", () => {
    const s = state({ folders, projects: [newProject("top"), newProject("deep", { folder_id: "in" }), newProject("pin", { folder_id: "a", pinned: true }), newProject("old", { archived_at: "2026-01-01T00:00:00Z" })] });
    const tree = treeOf(s, false);
    expect(tree.folders.map((f) => f.folder.id)).toEqual(["a", "b"]);
    expect(tree.folders[0].folders[0].projects.map((p) => p.id)).toEqual(["deep"]);
    expect(tree.pinned.map((p) => p.id)).toEqual(["pin"]);
    expect(tree.projects.map((p) => p.id)).toEqual(["top"]);
    expect(treeOf(s, true).projects.map((p) => p.id)).toEqual(["old", "top"]);
  });
  it("knows what is inside a folder", () => {
    expect([isWithin(folders, "in", "a"), isWithin(folders, "a", "a"), isWithin(folders, "a", "in"), isWithin(folders, undefined, "a")]).toEqual([true, true, false, false]);
  });
});

it("lets a person only complete and reopen", () => {
  const guard = { code: "open_children" };
  expect(phaseMove(task("a"), "done")).toBe("complete");
  expect(phaseMove(task("a", { close_guard: guard }), "done")).toBe("guarded");
  expect(phaseMove(task("a", { phase: "done" }), "idle")).toBe("reopen");
  expect(phaseMove(task("a", { phase: "cancelled" }), "idle")).toBe("reopen");
  expect(phaseMove(task("a", { phase: "cancelled" }), "done")).toBe("derived");
  expect(phaseMove(task("a"), "working")).toBe("derived");
  expect(phaseMove(task("a", { phase: "working" }), "working")).toBe("none");
});

describe("rows", () => {
  const rows = [
    row("a", { title: "Beta", priority: "low", updated_at: "2026-03-01T00:00:00Z" }, { machine: "m1" }),
    row("b", { title: "alpha", priority: "high", phase: "working", updated_at: "2026-03-03T00:00:00Z" }),
    row("c", { title: "Gamma", updated_at: "2026-03-02T00:00:00Z", part_of: "a" }, { machine: "m2" }),
  ];
  const span = () => ({ start: "2026-03-01", end: "2026-03-02" });
  const sorted = (sort: Parameters<typeof sortRows>[1], desc = false) => ids(sortRows(rows, sort, desc, span, (id) => (id === "m1" ? "Zed" : "Ant")));
  it("sorts by each column, rows without the value last both ways", () => {
    expect(sorted("title")).toBe("bac");
    expect(sorted("priority")).toBe("bca");
    expect(sorted("updated", true)).toBe("bca");
    expect(sorted("machine")).toBe("cab");
    expect(sorted("machine", true)).toBe("acb");
  });
  it("filters by several things at once", () => {
    const found = (f: Partial<typeof NO_FILTERS>) => ids(rows.filter((r) => matches(r, { ...NO_FILTERS, ...f })));
    expect(found({})).toBe("abc");
    expect(found({ text: " ALPHA " })).toBe("b");
    expect(found({ machine: "-" })).toBe("b");
    expect(found({ machine: "m1", priority: "low" })).toBe("a");
    expect(found({ machine: "m1", phase: "working" })).toBe("");
  });
  it("groups in the values' own order, those without last", () => {
    expect(bucketsOf(rows, "priority").map((b) => b.key)).toEqual(["high", "normal", "low"]);
    expect(bucketsOf(rows, "machine").map((b) => b.key)).toEqual(["m1", "m2", "-"]);
    expect(bucketsOf(rows, "parent").map((b) => `${b.key}:${ids(b.rows)}`)).toEqual(["a:c", "-:ab"]);
  });
  it("keeps an unread computer apart from none", () => {
    const mixed = [...rows, row("d", {}, { unread: true })];
    expect(bucketsOf(mixed, "machine").map((b) => `${b.key}:${ids(b.rows)}`)).toEqual(["m1:a", "m2:c", "-:b", "?:d"]);
    const found = (machine: string) => ids(mixed.filter((r) => matches(r, { ...NO_FILTERS, machine })));
    expect([found("-"), found("?")]).toEqual(["b", "d"]);
  });
});
