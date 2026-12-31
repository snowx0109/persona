// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearTaskCache } from "../../features/tasks";
import { t } from "../../i18n";
import { closeGuardMessageKey } from "../../lib/close-guard";
import { resetManagerChoice } from "../../lib/manager-choice";
import { resetRoster } from "../../lib/managers";
import { reset } from "../../lib/store";
import { Toasts } from "../../ui/atoms";
import { resetProjects } from "./api";
import { fakeHub, newProject, state, task, writes, type FakeHub } from "./projects.test-fixture";
import { ProjectsWorkspace } from "./ProjectsWorkspace";

vi.mock("../../ui/confirm", async (original) => ({ ...(await original<typeof import("../../ui/confirm")>()), askConfirm: () => Promise.resolve(true) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement, root: Root;

const flush = async (ms = 0) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};
/** Runs what a click started, the short wait before the view's choices are saved included. */
const settle = () => flush(700);

async function open(hub: Partial<FakeHub>, id?: string): Promise<FakeHub> {
  const made = fakeHub(hub);
  await act(async () => {
    root.render(<><ProjectsWorkspace id={id} /><Toasts /></>);
  });
  for (let i = 0; i < 4; i++) await flush();
  return made;
}

const $ = <T extends HTMLElement = HTMLElement>(css: string, at: ParentNode = document) => at.querySelector<T>(css);
const all = (css: string, at: ParentNode = document) => [...at.querySelectorAll<HTMLElement>(css)];
const text = (css: string) => all(css).map((e) => e.textContent);
function named(name: string, css = "button, [role=menuitem], [role=menuitemradio], [role=menuitemcheckbox], [role=tab], [role=radio]"): HTMLElement {
  const found = all(css).find((e) => e.getAttribute("aria-label") === name || e.textContent?.trim() === name || e.textContent?.trim().startsWith(name));
  if (!found) throw new Error(`nothing named ${name}: ${all(css).map((e) => e.getAttribute("aria-label") ?? e.textContent).join(" | ")}`);
  return found;
}
const click = async (e: HTMLElement) => {
  await act(async () => e.click());
  await flush();
};
function type(input: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string) {
  const proto = Object.getPrototypeOf(input) as object;
  act(() => {
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
}
const submit = async (input: HTMLInputElement | HTMLTextAreaElement) => {
  await act(async () => input.form?.requestSubmit());
  await flush();
};
const choice = (label: string) => {
  const found = all(".xp-choice").find((e) => $("span", e)?.textContent === label);
  return $<HTMLSelectElement>("select", found)!;
};

function dataTransfer() {
  const held = new Map<string, string>();
  return { setData: (k: string, v: string) => void held.set(k, v), getData: (k: string) => held.get(k) ?? "", get types() { return [...held.keys()]; }, effectAllowed: "", dropEffect: "" };
}
/** Drags one element onto another as the browser tells it: what is refused never gets its drop. */
async function drag(from: Element, to: Element): Promise<boolean> {
  const data = dataTransfer();
  const fire = (at: Element, name: string) => {
    const e = Object.assign(new Event(name, { bubbles: true, cancelable: true }), { dataTransfer: data });
    act(() => void at.dispatchEvent(e));
    return e.defaultPrevented;
  };
  fire(from, "dragstart");
  const takes = fire(to, "dragover");
  if (takes) fire(to, "drop");
  await flush();
  return takes;
}
const card = (title: string) => all(".xp-card").find((e) => e.textContent?.includes(title))!;
const column = (phase: string) => $(`[data-phase="${phase}"]`)!;
const row = (name: string) => all(".xp-tree-row").find((e) => $(".xp-tree-name", e)?.textContent === name)!;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-03-10T12:00:00") });
  reset();
  resetRoster();
  resetManagerChoice();
  clearTaskCache();
  resetProjects();
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  history.replaceState(null, "", "/xiumi-projects");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the project tree", () => {
  const projects = [newProject("p1", { name: "Site", folder_id: "f1" }), newProject("p2", { name: "App", order: 1 })];
  const folders = [{ id: "f1", name: "Work", order: 0 }, { id: "f2", name: "Inner", parent_id: "f1", order: 0 }];
  const tasks = [task("a", { phase: "done" }), task("b"), task("c", { phase: "cancelled" })];
  const task_meta = { a: { project_id: "p1" }, b: { project_id: "p1" }, c: { project_id: "p1" } };

  it("shows each project's progress, cancelled tasks left out, and 0 % for an empty one", async () => {
    await open({ state: state({ folders, projects, task_meta }), tasks });
    expect(all("[role=progressbar]").map((e) => e.getAttribute("aria-valuenow"))).toEqual(["50", "0"]);
  });

  it("makes a folder and a project, each named in place", async () => {
    const hub = await open({ state: state() });
    await click(named(t("xiumi-projects.new_folder")));
    type($<HTMLInputElement>(".xp-rename input")!, "Plans");
    await submit($<HTMLInputElement>(".xp-rename input")!);
    await click(named(t("xiumi-projects.new_project")));
    const input = $<HTMLInputElement>(".xp-rename input")!;
    await submit(input);
    expect($("[role=alert]", input.form!)?.textContent).toBe(t("xiumi-projects.name_empty"));
    type(input, " Trip ");
    await submit(input);
    expect(writes(hub)).toEqual(['POST /folders {"name":"Plans","parent_id":""}', 'POST  {"name":"Trip","folder_id":""}']);
    expect(location.pathname).toBe("/xiumi-projects/prj_new");
    expect(text(".xp-tree-name")).toEqual(expect.arrayContaining(["Plans", "Trip"]));
  });

  it("drops a project in a folder, and never a folder inside itself", async () => {
    const hub = await open({ state: state({ folders, projects }) });
    await drag(row("App"), row("Work"));
    expect(writes(hub)).toEqual(['PATCH /p2 {"folder_id":"f1"}']);
    await drag(row("Work"), row("Inner"));
    expect(writes(hub)).toHaveLength(1);
    expect(document.body.textContent).toContain(t("xiumi-projects.error_cycle"));
  });

  it("files a task dropped on a project, and takes it out again", async () => {
    const hub = await open({ state: state({ projects }), tasks: [task("a")] });
    expect(await drag(card("Task a"), row("App"))).toBe(true);
    expect(await drag(card("Task a"), row(t("xiumi-projects.unfiled")))).toBe(true);
    expect(writes(hub)).toEqual(['PATCH /tasks/a/meta {"project_id":"p2"}', 'PATCH /tasks/a/meta {"project_id":"-"}']);
  });

  it("puts the task back when the hub refuses to file it", async () => {
    await open({ state: state({ projects }), tasks: [task("a")], refuse: (a) => (a.method === "PATCH" ? { status: 409, body: { error: "x", code: "projects_unreadable" } } : undefined) });
    await drag(card("Task a"), row("App"));
    expect($(".xp-tree-count", row(t("xiumi-projects.unfiled")))?.textContent).toBe("1");
    expect(document.body.textContent).toContain(t("xiumi-projects.error_unreadable"));
  });

  it("folds a folder and remembers it", async () => {
    const hub = await open({ state: state({ folders, projects }) });
    await click($("button", row("Work"))!);
    expect(text(".xp-tree-name")).not.toContain("Site");
    await settle();
    expect(writes(hub)).toEqual(['PUT /prefs {"collapsed":["f1"]}']);
  });

  it("archives a project from its menu and shows it again on request", async () => {
    const hub = await open({ state: state({ projects }) });
    await click(named(t("xiumi-projects.project_actions", { name: "App" })));
    await click(named(t("xiumi-projects.archive")));
    expect(writes(hub)).toEqual(['PATCH /p2 {"archived":true}']);
    expect(text(".xp-tree-name")).not.toContain("App");
    await click(named(t("xiumi-projects.show_archived", { count: 1 })));
    expect(text(".xp-tree-name")).toContain("App");
  });
});

describe("the board", () => {
  it("shows one column per phase and marks a dropped task done through the Core Task route", async () => {
    const hub = await open({ tasks: [task("a"), task("b", { phase: "working" })] });
    expect(all("[data-phase]").map((e) => e.dataset.phase)).toEqual(["idle", "working", "waiting", "needs_you", "pending_review", "done"]);
    expect(column("working").textContent).toContain("Task b");
    await drag(card("Task a"), column("done"));
    expect(writes(hub)).toEqual(['PATCH /tasks/a {"done":true}']);
    expect(column("done").textContent).toContain("Task a");
    await drag(card("Task a"), column("idle"));
    expect(writes(hub)[1]).toBe('PATCH /tasks/a {"done":false}');
  });

  it("says why a guarded task cannot be closed, and sends nothing", async () => {
    const hub = await open({ tasks: [task("a", { close_guard: { code: "open_children" } })] });
    await drag(card("Task a"), column("done"));
    expect(writes(hub)).toEqual([]);
    expect(column("idle").textContent).toContain("Task a");
    expect(document.body.textContent).toContain(t(closeGuardMessageKey("open_children")));
  });

  it("says that the other phases follow the Agent", async () => {
    const hub = await open({ tasks: [task("a")] });
    await drag(card("Task a"), column("working"));
    expect(writes(hub)).toEqual([]);
    expect(document.body.textContent).toContain(t("xiumi-projects.phase_derived"));
  });

  it("keeps a task where it was when the hub refuses", async () => {
    await open({ tasks: [task("a")], refuse: (a) => (a.method === "PATCH" ? { status: 409, body: { error: "still open" } } : undefined) });
    await drag(card("Task a"), column("done"));
    expect(column("idle").textContent).toContain("Task a");
    expect(document.body.textContent).toContain("still open");
  });
});

describe("the other views", () => {
  const tasks = [
    task("a", { title: "Alpha", priority: "low" }),
    task("b", { title: "Beta", priority: "high", phase: "working" }),
    task("c", { title: "Gamma", part_of: "a", due_at: "2026-03-12T12:00:00" }),
  ];
  const titles = () => text(".xp-table .xp-title");

  it("switches views, keeps the choice, and sorts, filters and groups the table", async () => {
    const hub = await open({ tasks, details: { a: { agents: [{ machine_id: "m1", session_id: "s1", linked_at: "2026-03-03T00:00:00Z" }] as never } } });
    await click(named(t("xiumi-projects.layout_table")));
    await settle();
    expect(writes(hub)).toEqual(['PUT /prefs {"layout":"table"}']);
    await click(named(t("xiumi-projects.sort_title"), "th button"));
    expect(titles()).toEqual(["Alpha", "Beta", "Gamma"]);
    await click(named(t("xiumi-projects.sort_title"), "th button"));
    expect(titles()).toEqual(["Gamma", "Beta", "Alpha"]);
    type(choice(t("xiumi-projects.filter_machine")), "m1");
    expect(titles()).toEqual(["Alpha"]);
    type(choice(t("xiumi-projects.filter_priority")), "high");
    expect(titles()).toEqual([]);
    expect($(".xp-empty")?.textContent).toBe(t("xiumi-projects.no_matches"));
    type(choice(t("xiumi-projects.filter_machine")), "");
    type(choice(t("xiumi-projects.filter_priority")), "");
    type(choice(t("xiumi-projects.group")), "priority");
    expect(all(".xp-table-group").map((e) => e.textContent)).toEqual(["high", "normal", "low"].map((p) => `${t(`xiumi-projects.priority_${p as "high"}`)} 1`));
  });

  it("keeps an ascending order once the hub has answered, and after other answers", async () => {
    const old = task("d", { title: "Delta", updated_at: "2026-03-01T09:00:00Z" });
    const hub = await open({ state: state({ view_prefs: { layout: "table" } }), tasks: [task("a", { title: "Alpha" }), old] });
    expect(titles()).toEqual(["Alpha", "Delta"]);
    await click(named(t("xiumi-projects.sort_updated"), "th button"));
    expect(titles()).toEqual(["Delta", "Alpha"]);
    await settle();
    await settle();
    expect(writes(hub)).toEqual(['PUT /prefs {"layout":"table","sort_desc":false}']);
    expect(hub.state.view_prefs.sort_desc).toBe(false);
    expect(titles()).toEqual(["Delta", "Alpha"]);
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    await settle();
    expect(hub.asked.filter((a) => a.path.endsWith("/state"))).toHaveLength(2);
    expect(titles()).toEqual(["Delta", "Alpha"]);
  });

  it("tells tasks whose details are not read from those without a computer", async () => {
    const at = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 60_000).toISOString();
    const many = Array.from({ length: 203 }, (_, n) => task(`t${n}`, { title: `T${n}`, updated_at: at(n) }));
    const hub = await open({ state: state({ view_prefs: { layout: "table" } }), tasks: many, details: { t202: { agents: [{ machine_id: "m1", session_id: "s1", linked_at: at(0) }] as never } } });
    for (let i = 0; i < 60; i++) await flush();
    expect(hub.asked.filter((a) => /\/tasks\/t\d+$/.test(a.path))).toHaveLength(200);
    expect(all(".xp-toolbar [role=status]").map((e) => e.textContent)).toEqual([t("xiumi-projects.details_skipped", { count: 3, most: 200 })]);
    const machine = choice(t("xiumi-projects.filter_machine"));
    expect([...machine.options].map((o) => o.value)).toEqual(["", "m1", "-", "?"]);
    type(machine, "?");
    expect(titles()).toEqual(["T2", "T1", "T0"]);
    expect(all(".xp-table td:nth-child(4)").map((e) => e.textContent)).toEqual(Array(3).fill(t("xiumi-projects.machine_unread")));
    type(machine, "-");
    expect(titles()).not.toContain("T0");
    expect($(".xp-table td:nth-child(4)")?.textContent).toBe(t("xiumi-projects.no_machine"));
    type(machine, "");
    await click(named(t("xiumi-projects.layout_swimlane")));
    type(choice(t("xiumi-projects.lane")), "machine");
    expect(text(".xp-lane-name")).toEqual(["m11", `${t("xiumi-projects.no_machine")}199`, `${t("xiumi-projects.machine_unread")}3`]);
  });

  it("says that what it shows may be out of date while it cannot be read, and takes it back after", async () => {
    const hub = await open({ state: state({ view_prefs: { layout: "table" } }), tasks: [task("t1", { title: "Alpha" })] });
    for (let i = 0; i < 4; i++) await flush();
    hub.refuse = (a) => (a.path.startsWith("/api/v1/tasks/t") ? { status: 503, body: { error: "down" } } : undefined);
    hub.tasks = [task("t1", { title: "Beta", updated_at: "2026-03-06T09:00:00Z" })];
    for (let i = 0; i < 4; i++) await flush(i ? 0 : 20_000);
    expect(titles()).toEqual(["Beta"]);
    expect(text(".xp-toolbar [role=status]")).toEqual([t("xiumi-projects.details_stale", { count: 1 })]);
    hub.refuse = (a) => (a.path === "/api/v1/tasks" ? { status: 503, body: { error: "down" } } : undefined);
    hub.tasks = [task("t1", { title: "Gamma", updated_at: "2026-03-07T09:00:00Z" })];
    for (let i = 0; i < 4; i++) await flush(i ? 0 : 20_000);
    expect(titles()).toEqual(["Beta"]);
    expect(text(".xp-toolbar [role=status]")).toEqual([]);
    expect($("[role=alert]")?.textContent).toContain(t("xiumi-projects.stale"));
    hub.refuse = undefined;
    await click(named(t("xiumi-projects.retry")));
    for (let i = 0; i < 4; i++) await flush();
    expect(titles()).toEqual(["Gamma"]);
    expect(text("[role=alert]")).toEqual([]);
  });

  it("lets a project's last finished task go once it was deleted elsewhere", async () => {
    const hub = await open({ state: state({ view_prefs: { layout: "table" }, projects: [newProject("p")], task_meta: { t1: { project_id: "p" } } }), tasks: [task("t1", { title: "Alpha", phase: "done" })] }, "p");
    expect(titles()).toEqual(["Alpha"]);
    hub.refuse = (a) => (a.query?.includes("closed") ? { status: 503, body: { error: "down" } } : undefined);
    hub.tasks = [];
    for (let i = 0; i < 4; i++) await flush(i ? 0 : 20_000);
    expect(titles()).toEqual(["Alpha"]);
    expect($("[role=alert]")?.textContent).toContain(t("xiumi-projects.stale"));
    hub.refuse = undefined;
    await click(named(t("xiumi-projects.retry")));
    for (let i = 0; i < 4; i++) await flush();
    expect(titles()).toEqual([]);
    expect(text("[role=alert]")).toEqual([]);
  });

  it("draws lanes by priority or parent", async () => {
    await open({ state: state({ view_prefs: { layout: "swimlane" } }), tasks });
    const cells = (phase: string) => all(`[data-phase="${phase}"]`).map((e) => e.textContent);
    expect(cells("working").filter((x) => x?.includes("Beta"))).toHaveLength(1);
    const lanes = all('[data-phase="idle"]').length;
    expect(lanes).toBe(3);
    type(choice(t("xiumi-projects.lane")), "parent");
    expect(all('[data-phase="idle"]')).toHaveLength(2);
    expect(host.textContent).toContain("Alpha");
  });

  it("writes a dragged bar's dates back and draws what waits on what", async () => {
    const hub = await open({ state: state({ view_prefs: { layout: "gantt", scale: "day" }, task_meta: { a: { start_date: "2026-03-04", due_date: "2026-03-06" } } }), tasks, details: { a: { blocks: [{ id: "c", title: "Gamma" }] } } });
    expect(all("[data-dependency]").map((e) => e.dataset.dependency ?? e.getAttribute("data-dependency"))).toEqual(["a/c"]);
    const pull = async (at: Element, by: number, end = "pointerup") => {
      const fire = (name: string, clientX: number) => act(() => void at.dispatchEvent(Object.assign(new MouseEvent(name, { bubbles: true, button: 0, clientX }), { pointerId: 1 })));
      fire("pointerdown", 100);
      fire("pointermove", 100 + by);
      fire(end, 100 + by);
      await flush();
    };
    const bar = () => $('.xp-bar[data-task="a"]')!;
    await pull(bar(), 28 * 2);
    await pull($('[data-edge="end"]', bar())!, 28);
    await pull(bar(), 28, "pointercancel");
    await pull(bar(), 5);
    expect(writes(hub)).toEqual(['PATCH /tasks/a/meta {"start_date":"2026-03-06","due_date":"2026-03-08"}', 'PATCH /tasks/a/meta {"start_date":"2026-03-06","due_date":"2026-03-09"}']);
    await act(async () => void bar().dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })));
    expect(writes(hub)[2]).toBe('PATCH /tasks/a/meta {"start_date":"2026-03-05","due_date":"2026-03-08"}');
  });
});

describe("a project's own pages", () => {
  const p1 = newProject("p1", { name: "Site", icon: "🚀", description: "Ship it", direction_id: "d1", repos: [{ machine_id: "m1", path: "~/code/site" }] });
  const tasks = [task("a", { phase: "done", supervisor: "d1" }), task("b", { supervisor: "d1" }), task("x")];

  it("shows the goal, the progress and the places, and edits the name", async () => {
    const hub = await open({ state: state({ projects: [p1] }), tasks }, "p1");
    await click(named(t("xiumi-projects.tab_overview")));
    expect($(".xp-goal")?.textContent).toContain("Ship it");
    expect($(".xp-percent")?.textContent).toBe(t("xiumi-projects.percent", { percent: 50 }));
    expect($(".xp-repo")?.textContent).toContain("~/code/site");
    await click(named(t("xiumi-projects.edit")));
    const name = all(".xp-form input")[0] as HTMLInputElement;
    type(name, "New site");
    await submit(name);
    expect(writes(hub)).toEqual(['PATCH /p1 {"name":"New site","icon":"🚀","description":"Ship it"}']);
    expect($("h1")?.textContent).toBe("🚀 New site");
    await click(named(t("xiumi-projects.delete_project")));
    expect(writes(hub)[1]).toBe("DELETE /p1 null");
    expect(location.pathname).toBe("/xiumi-projects/all");
  });

  it("tells what happened, newest first", async () => {
    await open({ state: state({ projects: [p1] }), tasks, timelines: { a: [{ kind: "created", at: "2026-03-02T09:00:00Z" }, { kind: "closed", at: "2026-03-05T09:00:00Z" }] as never, b: [{ kind: "created", at: "2026-03-03T09:00:00Z" }] as never } }, "p1");
    await click(named(t("xiumi-projects.tab_activity")));
    for (let i = 0; i < 4; i++) await flush();
    expect(all(".xp-event").map((e) => `${e.dataset.kind} ${$(".xp-title", e)?.textContent}`)).toEqual(["closed Task a", "created Task b", "created Task a"]);
  });

  it("says when the project is gone, and when nothing can be read", async () => {
    await open({}, "p9");
    expect(host.textContent).toContain(t("xiumi-projects.gone"));
    act(() => root.unmount());
    root = createRoot(host);
    resetProjects();
    await open({ refuse: (a) => (a.path.endsWith("/state") ? { status: 409, body: { error: "x", code: "projects_unreadable" } } : undefined) });
    expect(host.textContent).toContain(t("xiumi-projects.error_unreadable"));
  });
});
