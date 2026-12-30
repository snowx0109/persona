// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearTaskCache, type TaskSummary } from "../../features/tasks";
import { t } from "../../i18n";
import { resetManagerChoice } from "../../lib/manager-choice";
import { resetRoster } from "../../lib/managers";
import { reset } from "../../lib/store";
import { Toasts } from "../../ui/atoms";
import { resetProjects } from "./api";
import { fakeHub, newProject, state, task, writes, type FakeHub } from "./projects.test-fixture";
import { ProjectsWorkspace } from "./ProjectsWorkspace";
import type { Workflow } from "./types";
import { badgeOf, kindDefaults, rejectTo, stageProblem, useWorkflows, type RunState, type WorkflowRun } from "./workflow";
import { notStarted, offered, OFFERED, role, ROLES, running, runStage } from "./workflow.test-fixture";

const held = vi.hoisted(() => ({ machines: [{ id: "mac", name: "Mac" }, { id: "box", name: "Box" }], readOnlySession: false }));
vi.mock("../../lib/store", async (original) => {
  const real = await original<typeof import("../../lib/store")>();
  return { ...real, useStore: (select: (s: object) => unknown) => real.useStore((s) => s) && select({ ...real.getState(), ...held }) };
});
const confirmed = vi.hoisted(() => vi.fn(() => Promise.resolve(true)));
vi.mock("../../ui/confirm", async (original) => ({ ...(await original<typeof import("../../ui/confirm")>()), askConfirm: confirmed }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement, root: Root;

const flush = async () => {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
  }
};
async function open(hub: Partial<FakeHub>, path = "/xiumi-projects/p1/tasks/a"): Promise<FakeHub> {
  const made = fakeHub({ state: state({ projects: [newProject("p1")], task_meta: { a: { project_id: "p1" } } }), tasks: [task("a")], ...hub });
  history.replaceState(null, "", path);
  await act(async () => root.render(<><ProjectsWorkspace id="p1" /><Toasts /></>));
  await flush();
  return made;
}
const all = (css: string) => [...document.querySelectorAll<HTMLElement>(css)];
const dialog = () => document.querySelector<HTMLElement>("[role=dialog]")!;
const panel = () => document.querySelector<HTMLElement>(".xw-panel")!;
const maybe = (name: string, css = "button") => all(css).find((e) => e.getAttribute("aria-label") === name || e.textContent?.trim() === name);
function named(name: string, css = "button"): HTMLElement {
  const found = maybe(name, css) ?? all(css).find((e) => e.textContent?.trim().startsWith(name));
  if (!found) throw new Error(`nothing named ${name}: ${all(css).map((e) => e.getAttribute("aria-label") ?? e.textContent).join(" | ")}`);
  return found;
}
const click = async (e: HTMLElement) => {
  await act(async () => e.click());
  await flush();
};
function field<T extends HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(label: string, nth = 0): T {
  const found = all("label").filter((l) => l.textContent?.trim() === label)[nth] as HTMLLabelElement | undefined;
  if (!found?.control) throw new Error(`no field ${label} ${nth}`);
  return found.control as unknown as T;
}
function type(input: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input) as object, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
}
const sent = (hub: FakeHub, path: string) => hub.asked.filter((a) => a.method !== "GET" && a.path.includes(path));
const w = (key: string, args?: Record<string, string | number>) => t(`xiumi-projects.${key}`, args);

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-03-10T12:00:00Z") });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  reset();
  resetProjects();
  clearTaskCache();
  resetManagerChoice();
  resetRoster();
  confirmed.mockClear();
  confirmed.mockResolvedValue(true);
  held.readOnlySession = false;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("a stage", () => {
  const [, strict] = OFFERED;
  it("sends its work back to the last stage that made a commit", () => {
    expect(rejectTo(strict.stages, 2)).toBe(1);
    expect(rejectTo([strict.stages[0], strict.stages[0], strict.stages[2]], 2)).toBe(1);
    expect(rejectTo(strict.stages, 0)).toBe(0);
  });
  it("says why it cannot run", () => {
    const [investigate, implement, review] = strict.stages;
    const why = (stages: Workflow["stages"], i: number) => stageProblem(stages, i, ROLES);
    expect(strict.stages.map((_, i) => why(strict.stages, i))).toEqual([undefined, undefined, undefined]);
    expect(why([{ ...implement, name: " " }], 0)).toBe("name");
    expect(why([{ ...implement, role: "" }], 0)).toBe("role");
    expect(why([{ ...investigate, contract: { commit: true } }], 0)).toBe("readonly_commit");
    expect(why([{ ...implement, role: "@review" }], 0)).toBe("role_readonly");
    expect(why([review], 0)).toBe("first_verdict");
    expect(why([investigate, review], 1)).toBe("no_commit");
    expect(why([{ ...implement, contract: {} }], 0)).toBe("contract");
  });
  it("takes a role that can do its kind", () => {
    expect(kindDefaults("implement", ROLES).role).toBe("@dev");
    expect(kindDefaults("verify", ROLES)).toMatchObject({ role: "@review", readonly: true, contract: { commit: true, verdict: true } });
    expect(kindDefaults("implement", [role("@review", "review")], "@old").role).toBe("@old");
  });
});

describe("the badge", () => {
  const badge = (over: object, phase = "working") =>
    badgeOf(task("a", { phase, role_pipeline: { state: "running", current: 1, total: 3, stages: [{ kind: "investigate" }, { kind: "review" }, { kind: "custom" }], ...over } }) as TaskSummary);
  it("says where the pipeline is, and marks what waits for the owner", () => {
    expect(badgeOf(task("a"))).toBeUndefined();
    expect(badge({})).toEqual({ text: w("wf_badge_review", { n: 2, total: 3 }), attention: false });
    expect(badge({ effective_state: "rework", current: 0 })?.text).toBe(w("wf_badge_rework", { n: 1, total: 3 }));
    const passed = (phase: string, meta = {}) => badgeOf(task("a", { phase, role_pipeline: { state: "pending_review", current: 1, total: 2, stages: [], owner_action_required: false } }) as TaskSummary, meta);
    expect(passed("working")).toEqual({ text: w("wf_badge_checking"), attention: false });
    expect(passed("working", { workflow_run: { require_owner_acceptance: true } })).toEqual({ text: w("wf_badge_accept"), attention: true });
    expect(passed("pending_review")).toEqual({ text: w("wf_badge_accept"), attention: true });
    expect(badge({ state: "needs_user" })).toEqual({ text: w("wf_badge_blocked", { n: 2, total: 3 }), attention: true });
    expect(badge({ effective_state: "receipt_missing", owner_action_required: false })?.attention).toBe(false);
    expect(badge({ state: "completed" })).toBeUndefined();
    expect(badge({}, "done")).toBeUndefined();
  });
  it("stands on the card without another request", async () => {
    const hub = await open({ tasks: [task("a", { phase: "working", role_pipeline: { state: "running", current: 1, total: 2, stages: [{ kind: "implement" }, { kind: "review" }] } })] }, "/xiumi-projects/p1");
    expect(document.querySelector(".xp-card")?.textContent).toContain(w("wf_badge_review", { n: 2, total: 2 }));
    expect(hub.asked.some((a) => a.path.includes("workflow") || a.path.includes("pipeline"))).toBe(false);
  });
});

describe("starting a task", () => {
  const repos = [{ machine_id: "gone", path: "/old" }, { machine_id: "box", path: "/src/app" }];
  it("offers the project's default and its folder", async () => {
    const hub = await open({ state: state({ projects: [newProject("p1", { default_workflow_id: "wf_builtin_strict", repos })], task_meta: { a: { project_id: "p1" } } }) });
    expect(panel().textContent).toContain(w("wf_none"));
    await click(named(w("wf_start")));
    expect(field<HTMLSelectElement>(w("workflow_pick")).value).toBe("wf_builtin_strict");
    expect(field<HTMLSelectElement>(w("machine")).value).toBe("box");
    expect(field<HTMLInputElement>(w("repo_path")).value).toBe("/src/app");
    expect(document.querySelector(".xw-chain")?.textContent).toContain("@codeinsight");
    await act(async () => field<HTMLInputElement>(w("repo_path")).form!.requestSubmit());
    await flush();
    expect(sent(hub, "/workflow/start")[0].body).toEqual({ workflow_id: "wf_builtin_strict", machine_id: "box", path: "/src/app" });
    expect(document.body.textContent).toContain(w("wf_started"));
    expect(all(".xw-steps > li")).toHaveLength(3);
    expect(document.querySelector(".xw-start")).toBeNull();
  });
  it("changes the folder with the computer", async () => {
    await open({ state: state({ projects: [newProject("p1", { repos: [...repos, { machine_id: "mac", path: "~/app" }] })], task_meta: { a: { project_id: "p1" } } }) });
    await click(named(w("wf_start")));
    type(field(w("repo_path")), "/typed/on/box");
    type(field(w("machine")), "mac");
    expect(field<HTMLInputElement>(w("repo_path")).value).toBe("~/app");
    await act(async () => root.render(null));
    await open({ state: state({ projects: [newProject("p1", { repos })], task_meta: { a: { project_id: "p1" } } }) });
    await click(named(w("wf_start")));
    type(field(w("machine")), "mac");
    expect(field<HTMLInputElement>(w("repo_path")).value).toBe("");
    expect((all(".xw-start button[type=submit]")[0] as HTMLButtonElement).disabled).toBe(true);
  });
  it("names no computer when an Agent is there, and says why it was refused", async () => {
    const hub = await open({ runs: { a: notStarted({ has_agent: true }) }, refuse: (a) => (a.path.endsWith("/start") ? { status: 409, body: { error: "x", code: "workflow_running" } } : undefined) });
    await click(named(w("wf_start")));
    expect(panel().textContent).toContain(w("wf_has_agent"));
    await act(async () => field<HTMLSelectElement>(w("workflow_pick")).form!.requestSubmit());
    await flush();
    expect(sent(hub, "/start")[0].body).toEqual({ workflow_id: "wf_builtin_standard" });
    expect(document.body.textContent).toContain(w("wf_error_workflow_running"));
    expect(document.querySelector(".xw-start")).not.toBeNull();
  });
  it("is not offered without roles, for a stage nobody can do, or to a reader", async () => {
    await open({ runs: { a: notStarted({ actions: [], available: offered({ roles: [], roles_missing: "off" }) }) } });
    expect(panel().textContent).toContain(w("wf_off"));
    expect(maybe(w("wf_start"))).toBeUndefined();
    await act(async () => root.render(null));
    const [standard] = OFFERED;
    await open({ runs: { a: notStarted({ has_agent: true, available: offered({ workflows: [{ ...standard, stages: [{ ...standard.stages[0], runs_as: undefined }] }] }) }) } });
    await click(named(w("wf_start")));
    expect((all(".xw-start button[type=submit]")[0] as HTMLButtonElement).disabled).toBe(true);
    await act(async () => root.render(null));
    held.readOnlySession = true;
    await open({});
    expect(maybe(w("wf_start"))).toBeUndefined();
  });
});

describe("a run", () => {
  const steps = () => all(".xw-steps > li").map((li) => li.dataset.state);
  it("shows every stage, and a stage's session when it is opened", async () => {
    await open({ runs: { a: running({ rounds: 1, stages: [
      runStage("implement", "running", { current: true, reworks: 1, session: { machine_id: "mac", session_id: "s1" }, head: "0123456789abcdef" }),
      runStage("review", "rejected", { rejections: 1, verdict: "changes", findings: ["The empty list crashes"] }),
    ] }) } });
    expect(steps()).toEqual(["running", "rejected", "pending"]);
    expect(panel().textContent).toContain(w("wf_rounds", { n: 1, max: 2 }));
    expect(panel().textContent).toContain(w("wf_next_stage", { stage: w("wf_stage_review") }));
    await click(named(`2. ${w("wf_stage_review")}`));
    expect(panel().textContent).toContain("The empty list crashes");
    expect(panel().textContent).toContain(w("wf_no_session"));
    await click(named(`1. ${w("wf_stage_implement")}`));
    await click([...panel().querySelectorAll<HTMLElement>(".xw-details button")][0]);
    expect(location.pathname).toContain("s1");
  });
  it("resumes, recovers and cancels through the pipeline's own routes, at the revision shown", async () => {
    const hub = await open({ runs: { a: running({ state: "blocked", reason: "rounds_used_up", actions: ["resume", "cancel"], recover: ["retry_stage", "handoff_supervisor", "archive"], next: undefined }) } });
    expect(panel().textContent).toContain(w("wf_rounds_used_up"));
    expect(maybe(t("role-pipeline.recovery_retry_stage"))).toBeUndefined();
    await click(named(w("wf_resume")));
    await click(named(t("role-pipeline.recovery_handoff_supervisor")));
    confirmed.mockResolvedValueOnce(false);
    await click(named(w("wf_cancel")));
    expect(sent(hub, "/cancel")).toHaveLength(0);
    await click(named(w("wf_cancel")));
    expect(sent(hub, "/pipeline/").map((a) => a.path.split("/").at(-1))).toEqual(["resume", "recover", "cancel"]);
    expect(sent(hub, "/recover")[0].body).toMatchObject({ action: "handoff_supervisor", expected_revision: 7 });
    expect(sent(hub, "/cancel")[0].body).toMatchObject({ expected_revision: 7 });
  });
  it("is accepted with one press at its last stop, unless the hub holds the task open", async () => {
    const waiting = running({ state: "waiting_owner", stages: [runStage("implement", "passed"), runStage("review", "passed", { verdict: "pass" })], gate: { state: "waiting_owner", checking: true }, next: { to: "finish" } });
    const hub = await open({ tasks: [task("a", { phase: "pending_review" })], runs: { a: waiting } });
    expect(steps()).toEqual(["passed", "passed", "waiting_owner"]);
    expect(panel().textContent).toContain(w("wf_accept_checking"));
    expect(maybe(w("mark_done"))).toBeUndefined();
    await click(named(w("delivery_accept")));
    expect(writes(hub)).toContain('PATCH /tasks/a {"done":true}');
    await act(async () => root.render(null));
    clearTaskCache();
    await open({ tasks: [task("a", { phase: "pending_review", close_guard: { code: "criteria" } })], runs: { a: waiting } });
    expect((named(w("delivery_accept")) as HTMLButtonElement).disabled).toBe(true);
  });
  it.each<[RunState, Partial<WorkflowRun>, string]>([
    ["unavailable", { reason: "off" }, "wf_off"],
    ["waiting_agent", {}, "wf_needs_agent"],
    ["reviewing", {}, "wf_supervisor_closes"],
    ["paused", {}, "wf_paused"],
    ["blocked", { reason: "stage_blocked" }, "wf_blocked"],
    ["blocked", { reason: "question", detail: "In the hub's language" }, "wf_question"],
    ["waiting_agent", { reason: "starting" }, "wf_agent_starting"],
    ["waiting_owner", { reason: "early_check", gate: { state: "waiting_owner" } }, "wf_accept_early"],
    ["completed", { gate: { state: "closed", by_supervisor: true } }, "wf_gate_supervisor"],
    ["completed", { gate: { state: "closed" } }, "wf_gate_unasked"],
  ])("has words for %s", async (is, over, key) => {
    await open({ runs: { a: running({ state: is, next: undefined, ...over }) } });
    expect(panel().textContent).toContain(w(key));
  });
  it("does not say every stage passed while one is left, or that the owner accepted what the supervisor closed", async () => {
    const stages = [runStage("implement", "passed"), runStage("review", "running", { current: true })];
    await open({ runs: { a: running({ state: "waiting_owner", reason: "early_check", stages, gate: { state: "waiting_owner" } }) } });
    expect(steps()).toEqual(["passed", "running", "waiting_owner"]);
    expect(panel().textContent).not.toContain(w("wf_accept_now"));
    expect(maybe(w("wf_cancel"))).toBeDefined();
    await act(async () => root.render(null));
    await open({ runs: { a: running({ state: "completed", stages: [runStage("implement", "passed")], gate: { state: "closed", by_supervisor: true }, actions: [], next: undefined }) } });
    expect(all(".xw-steps > li").at(-1)?.textContent).not.toContain(w("wf_stage_state_passed"));
    expect(maybe(w("wf_cancel"))).toBeUndefined();
  });
  it("says why its first Agent did not start", async () => {
    await open({ runs: { a: running({ state: "waiting_agent", reason: "start_failed", detail: "no tmux", actions: ["start", "cancel"], available: offered(), next: undefined }) } });
    expect(panel().textContent).toContain(w("wf_agent_failed", { reason: "no tmux" }));
    expect(maybe(w("wf_start_again"))).toBeDefined();
  });
  it("shows a pipeline from elsewhere by its kinds, and keeps the drawer when the read fails", async () => {
    await open({ runs: { a: running({ workflow: undefined, gate: undefined, stages: [runStage("implement", "running", { name: undefined })] }) } });
    expect(panel().textContent).toContain(w("wf_elsewhere"));
    expect(panel().textContent).toContain(t("role-pipeline.kind_implement"));
    await act(async () => root.render(null));
    await open({ refuse: (a) => (a.path.endsWith("/workflow") ? { status: 502, body: { error: "down" } } : undefined) });
    expect(panel().textContent).toContain(w("wf_unread"));
    expect(maybe(w("mark_done"))).toBeDefined();
  });
});

it("never shows one manager's workflows as another's", async () => {
  let release = () => {};
  fakeHub({ hold: () => new Promise<void>((done) => (release = done)) });
  const seen: (string | undefined)[] = [];
  function Probe({ manager }: { manager: string }) {
    seen.push(useWorkflows(manager, 1).value?.workflows[0]?.id);
    return null;
  }
  await act(async () => root.render(<Probe manager="home" />));
  await flush();
  await act(async () => release());
  await flush();
  expect(seen.at(-1)).toBe(OFFERED[0].id);
  const before = seen.length;
  await act(async () => root.render(<Probe manager="work" />));
  await flush();
  expect(new Set(seen.slice(before))).toEqual(new Set([undefined]));
});

describe("the templates", () => {
  const own: Workflow = { id: "wf_1", name: "Ours", stages: OFFERED[0].stages, max_rework_rounds: 2, require_owner_acceptance: true };
  const card = (name: string) => all(".xw-card").find((c) => c.querySelector("h3")?.textContent === name)!;
  const press = (name: string, label: string) => click([...card(name).querySelectorAll("button")].find((b) => b.textContent === label)!);
  const templates = async (hub: Partial<FakeHub> = {}) => {
    const made = await open(hub, "/xiumi-projects/p1");
    await click(named(w("wf_templates")));
    return made;
  };
  const saveIt = async () => {
    await act(async () => document.querySelector<HTMLFormElement>(".xw-editor")!.requestSubmit());
    await flush();
  };

  it("copies a built-in one into the editor and makes it a new one", async () => {
    const hub = await templates();
    expect(all(".xw-card")).toHaveLength(3);
    expect([...card(w("wf_name_strict")).querySelectorAll("button")].map((b) => b.textContent)).toEqual([w("wf_set_default"), w("wf_copy")]);
    await press(w("wf_name_strict"), w("wf_copy"));
    expect(field<HTMLSelectElement>(w("wf_role")).value).toBe("@codeinsight");
    type(field(w("name")), "Ours");
    await saveIt();
    const [made] = sent(hub, "/workflows");
    expect(made).toMatchObject({ method: "POST", path: "/api/v1/xiumi/workflows", body: { name: "Ours", max_rework_rounds: 2, require_owner_acceptance: true } });
    expect((made.body?.stages as { on_reject_stage_id?: string }[]).map((s) => s.on_reject_stage_id)).toEqual([undefined, undefined, "implement"]);
    expect(card("Ours")).toBeDefined();
  });
  it("cuts the name of a copy to what the hub takes", async () => {
    await templates({ state: state({ projects: [newProject("p1")], workflows: [{ ...own, name: "长".repeat(200) }] }) });
    await press("长".repeat(200), w("wf_copy"));
    const { value } = field<HTMLInputElement>(w("name"));
    expect([...value]).toHaveLength(200);
    expect(value.endsWith(w("wf_copy_name", { name: "" }))).toBe(true);
  });
  it("starts a new one that can be saved with a name alone", async () => {
    const hub = await templates();
    await click(named(w("wf_new")));
    const save = () => named(w("save")) as HTMLButtonElement;
    expect(save().disabled).toBe(true);
    type(field(w("name")), "Mine");
    expect(save().disabled).toBe(false);
    await saveIt();
    expect((sent(hub, "/workflows")[0].body?.stages as { kind: string; role: string }[]).map((s) => [s.kind, s.role])).toEqual([["implement", "@dev"], ["review", "@review"]]);
  });
  it("moves, adds and removes stages, and refuses an order that cannot run", async () => {
    await templates({ state: state({ projects: [newProject("p1")], workflows: [own] }) });
    await press("Ours", t("xiumi-projects.edit"));
    const heads = () => all(".xw-editor h4").map((h) => h.textContent);
    const [make, look] = own.stages.map((s) => s.name);
    expect(heads()).toEqual([`1. ${make}`, `2. ${look}`]);
    await click(named(w("wf_move_down", { stage: make })));
    expect(heads()).toEqual([`1. ${look}`, `2. ${make}`]);
    expect(dialog().textContent).toContain(w("wf_problem_first_verdict"));
    expect((named(w("save")) as HTMLButtonElement).disabled).toBe(true);
    const data = new Map<string, string>();
    const drag = (e: Element, kind: string) =>
      act(() => {
        const event = new Event(kind, { bubbles: true, cancelable: true });
        Object.assign(event, { dataTransfer: { types: [...data.keys()], setData: (k: string, v: string) => data.set(k, v), getData: (k: string) => data.get(k) ?? "" } });
        e.dispatchEvent(event);
      });
    drag(all(".xw-grip")[1], "dragstart");
    drag(all(".xw-editor .xw-card")[0], "drop");
    expect(heads()).toEqual([`1. ${make}`, `2. ${look}`]);
    await click(named(w("wf_add_stage")));
    expect(heads()).toHaveLength(3);
    await click(all(".xw-editor .xw-card")[2].querySelector<HTMLElement>(`[aria-label^="${w("wf_remove_stage", { stage: "" }).slice(0, 2)}"]`)!);
    await click(named(w("wf_remove_stage", { stage: look })));
    await click(named(w("wf_remove_stage", { stage: make })));
    expect(dialog().textContent).toContain(w("wf_problem_empty"));
  });
  it("holds a kind to what it must do", async () => {
    await templates();
    await click(named(w("wf_new")));
    const second = () => all(".xw-editor .xw-card")[1];
    const box = (label: string) => [...second().querySelectorAll("label")].find((l) => l.textContent?.trim() === label)!.control as HTMLInputElement;
    expect([box(w("wf_contract_verdict")).disabled, box(w("wf_readonly")).disabled]).toEqual([true, true]);
    type(field(w("wf_kind"), 1), "implement");
    expect([box(w("wf_readonly")).checked, box(w("wf_contract_verdict")).checked]).toEqual([false, false]);
    expect(field<HTMLSelectElement>(w("wf_role"), 1).value).toBe("@dev");
    expect([...field<HTMLSelectElement>(w("wf_role"), 1).options].find((o) => o.value === "@review")?.disabled).toBe(true);
    await click(box(w("wf_contract_commit")));
    expect(second().textContent).toContain(w("wf_problem_contract"));
  });
  it("asks before it drops changes, and only then", async () => {
    await templates();
    await click(named(w("wf_new")));
    await click(named(w("cancel")));
    expect(confirmed).not.toHaveBeenCalled();
    await click(named(w("wf_new")));
    type(field(w("name")), "Mine");
    confirmed.mockResolvedValueOnce(false);
    await click(named(w("cancel")));
    expect(document.querySelector(".xw-editor")).not.toBeNull();
    await click(named(w("cancel")));
    expect(document.querySelector(".xw-editor")).toBeNull();
  });
  it("keeps what was written when the hub refuses it", async () => {
    await templates({ refuse: (a) => (a.method === "POST" && a.path.endsWith("/workflows") ? { status: 400, body: { error: "stage 1 needs a role" } } : undefined) });
    await click(named(w("wf_new")));
    type(field(w("name")), "Mine");
    await saveIt();
    expect(field<HTMLInputElement>(w("name")).value).toBe("Mine");
    expect(document.querySelector(".xw-editor .xd-actions [role=alert]")?.textContent).toBeTruthy();
  });
  it("sets the project's default here and on the overview, and deletes one after asking", async () => {
    const hub = await templates({ state: state({ projects: [newProject("p1")], workflows: [own] }) });
    await press("Ours", w("wf_set_default"));
    expect(sent(hub, "/projects/p1")[0].body).toEqual({ default_workflow_id: "wf_1" });
    expect(card("Ours").textContent).toContain(w("wf_default"));
    await press("Ours", w("wf_delete"));
    expect(sent(hub, "/workflows/wf_1")[0].method).toBe("DELETE");
    expect(card("Ours")).toBeUndefined();
    await click(named(t("ui-atoms.close")));
    await click(named(w("tab_overview"), "[role=tab]"));
    type(field(w("wf_default_label")), "wf_builtin_quick");
    await flush();
    expect(sent(hub, "/projects/p1").at(-1)?.body).toEqual({ default_workflow_id: "wf_builtin_quick" });
  });
  it("only shows them to a reader", async () => {
    held.readOnlySession = true;
    await templates();
    expect(all(".xw-card")).toHaveLength(3);
    expect(all(".xw-card button")).toHaveLength(0);
    expect(maybe(w("wf_new"))).toBeUndefined();
  });
});
