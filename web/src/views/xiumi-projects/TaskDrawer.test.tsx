// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { clearTaskCache } from "../../features/tasks";
import { t } from "../../i18n";
import { closeGuardMessageKey } from "../../lib/close-guard";
import { resetManagerChoice } from "../../lib/manager-choice";
import { resetRoster } from "../../lib/managers";
import { navigate, parse } from "../../lib/router";
import { reset } from "../../lib/store";
import { Toasts } from "../../ui/atoms";
import { taskAddress } from "./address";
import { resetProjects } from "./api";
import { useDelivery, type DeliveryReader } from "./delivery";
import { rowsOf } from "./DiffTab";
import { fakeHub, newProject, state, task, writes, type FakeHub } from "./projects.test-fixture";
import { ProjectsWorkspace } from "./ProjectsWorkspace";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HEAD = "0123456789abcdef0123456789abcdef01234567";
let host: HTMLDivElement, root: Root;

const flush = async () => {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
  }
};
/** The page at the address the browser has, as the app draws it. */
async function draw() {
  const at = location.pathname.split("/").filter(Boolean);
  await act(async () => root.render(<><ProjectsWorkspace id={at[1]} /><Toasts /></>));
  await flush();
}
async function open(hub: Partial<FakeHub>, tab?: string): Promise<FakeHub> {
  const made = fakeHub({ state: state({ projects: [newProject("p1")], task_meta: { a: { project_id: "p1" } } }), tasks: [task("a")], ...hub });
  history.replaceState(null, "", "/xiumi-projects/p1/tasks/a");
  await draw();
  if (tab) await click(named(tab, "[role=tab]"));
  return made;
}
const dialog = () => document.querySelector<HTMLElement>("[role=dialog]")!;
const words = () => dialog().textContent ?? "";
const all = (css: string) => [...document.querySelectorAll<HTMLElement>(css)];
function named(name: string, css = "button"): HTMLElement {
  const found = all(css).find((e) => e.getAttribute("aria-label") === name || e.textContent?.trim().startsWith(name));
  if (!found) throw new Error(`nothing named ${name}: ${all(css).map((e) => e.getAttribute("aria-label") ?? e.textContent).join(" | ")}`);
  return found;
}
const click = async (e: HTMLElement) => {
  await act(async () => e.click());
  await flush();
};
const deliveries = (hub: FakeHub) => hub.asked.filter((a) => a.path.endsWith("/delivery")).map((a) => a.query ?? "");
const run = (n: number, over: object = {}) => ({ n, machine_id: "mac", session_id: `s${n}`, role: "work", title: `Session ${n}`, model: "m-1", state: "idle", started_at: "2026-03-01T01:00:00Z", ended_at: "2026-03-01T02:00:00Z", duration_seconds: 3600, ...over });
const tokens = (input: number) => ({ input, output: 0, cache_read: 0, cache_write: 0, total: input });

const type = (text: string) => {
  const area = document.querySelector("textarea")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, text);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return area;
};
const submit = async (area: HTMLTextAreaElement) => {
  await act(async () => area.form!.requestSubmit());
  await flush();
};
/** Holds back the answers that match, each as it was when it was asked for, until the returned function is called. */
function holdBack(hub: FakeHub, match: (a: FakeHub["asked"][number]) => boolean): () => Promise<void> {
  let open = () => {};
  const gate = new Promise<void>((done) => (open = done));
  hub.hold = (a) => (match(a) ? gate : undefined);
  return async () => {
    open();
    await flush();
  };
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-03-10T12:00:00Z") });
  reset();
  resetRoster();
  resetManagerChoice();
  clearTaskCache();
  resetProjects();
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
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

describe("the drawer's address", () => {
  it("keeps the project the app's route", () => {
    expect(taskAddress("p1", "a/b")).toBe("/xiumi-projects/p1/tasks/a%2Fb");
    expect(parse(taskAddress("p1", "a"))).toEqual({ name: "xiumi-projects", id: "p1" });
  });

  it("opens from a card, closes back to the project and leaves the page mounted", async () => {
    fakeHub({ state: state({ projects: [newProject("p1")], task_meta: { a: { project_id: "p1" } } }), tasks: [task("a")] });
    history.replaceState(null, "", "/xiumi-projects/p1");
    await draw();
    const card = document.querySelector(".xp-card");
    await click(named("Task a", ".xp-card button"));
    expect(location.pathname).toBe("/xiumi-projects/p1/tasks/a");
    expect(dialog()).toBeTruthy();
    await click(named(t("ui-atoms.close"), "[role=dialog] button"));
    expect(location.pathname).toBe("/xiumi-projects/p1");
    expect(dialog()).toBeNull();
    expect(document.querySelector(".xp-card")).toBe(card);
    act(() => navigate("/xiumi-projects/p1/tasks/%E0"));
    expect(dialog()).toBeNull();
  });

  it("says when the task is not there", async () => {
    await open({ tasks: [], deliveries: {} });
    expect(words()).toContain(t("xiumi-projects.delivery_gone"));
  });
});

describe("the overview", () => {
  it("shows the criteria, the output and what holds the task open, and reads nothing else", async () => {
    const hub = await open({
      deliveries: {
        a: {
          overview: {
            task: { close_guard: { code: "outside_decision_pending" }, delivery: { state: "pr" }, pr_status: { url: "https://example.com/pr/1", title: "Fix it", state: "open", checks: "failure" }, other_prs: [{ url: "javascript:alert(1)", title: "Odd" }] },
            description: "Make it work",
            blocks: [{ id: "b", title: "Announce it" }],
            criteria: [{ criterion: "Tests pass", state: "met", evidence: "go test ok" }, { criterion: "Docs", state: "not_met" }, { criterion: "Old", state: "dropped" }, { criterion: "New", state: "unchecked" }],
          },
        },
      },
    });
    expect(deliveries(hub)).toEqual([""]);
    expect(words()).toContain("Make it work");
    expect(all(".xd-criterion").map((e) => e.dataset.state)).toEqual(["met", "not_met", "dropped", "unchecked"]);
    expect(words()).toContain(t("xiumi-projects.delivery_criteria_met", { met: 1, total: 3 }));
    expect(words()).toContain("go test ok");
    expect(words()).toContain(`${t("xiumi-projects.delivery_blocks")}Announce it`);
    expect(words()).toContain(t("xiumi-projects.delivery_checks_failing"));
    expect(all(".xd-pull a").map((e) => e.getAttribute("href"))).toEqual(["https://example.com/pr/1"]);
    // the hub holds the task open, so the page does not offer to close it
    expect(words()).toContain(t(closeGuardMessageKey("outside_decision_pending")));
    expect((named(t("xiumi-projects.mark_done"), ".xd-actions button") as HTMLButtonElement).disabled).toBe(true);
    await click(named(t("xiumi-projects.mark_done"), ".xd-actions button"));
    expect(writes(hub)).toEqual([]);
  });

  it.each([undefined, "0001-01-01T00:00:00Z"])("leaves its dates out when they are %s", async (at) => {
    const line = t("xiumi-projects.delivery_dates", { created: "", updated: "" }).slice(0, 4);
    await open({ tasks: [task("a", { created_at: at, updated_at: at })] });
    expect(words()).not.toContain(line);
    await act(async () => root.render(null));
    clearTaskCache();
    await open({ tasks: [task("a", { created_at: "2026-03-01T00:00:00Z", updated_at: "2026-03-02T00:00:00Z" })] });
    expect(words()).toContain(line);
  });
  it("keeps what is on screen when reading it again fails", async () => {
    const hub = await open({ deliveries: { a: { overview: { description: "Make it work" } } } });
    hub.refuse = (a) => (a.path.endsWith("/delivery") ? { status: 503, body: { error: "away", code: "assistant_offline" } } : undefined);
    await click(named(t("xiumi-projects.delivery_refresh")));
    expect(words()).toContain("Make it work");
    hub.refuse = undefined;
    await click(named(t("xiumi-projects.retry"), "[role=alert] button"));
    expect(all("[role=dialog] [role=alert]")).toEqual([]);
  });
});

describe("the runs", () => {
  const parts = { runs: { total: 3, items: [run(1), run(2, { state: "offline", archived: true }), run(3, { role: "review" })] } };

  it("lists every rework, and reads a session's steps only when it is opened", async () => {
    const hub = await open(
      {
        deliveries: { a: parts },
        items: {
          "mac/s1": [
            { has_more: true, items: [{ id: "c", seq: 20, role: "assistant", kind: "tool_use", tool_use_id: "c", tool_name: "Bash", tool_input: { command: "make" } }, { id: "d", seq: 21, role: "user", kind: "tool_result", tool_use_id: "c", text: "boom", is_error: true }] },
            { items: [{ id: "a", seq: 1, role: "user", kind: "text", text: "Please build" }] },
          ],
        },
      },
      t("xiumi-projects.delivery_tab_runs"),
    );
    expect(deliveries(hub)).toEqual(["", "?include=runs"]);
    expect(all(".xd-run b").map((e) => e.textContent)).toEqual([t("xiumi-projects.delivery_run_review", { n: 3 }), t("xiumi-projects.delivery_run", { n: 2 }), t("xiumi-projects.delivery_run", { n: 1 })]);
    expect(hub.asked.some((a) => a.path.includes("/items"))).toBe(false);
    await click(all(".xd-run-head")[2]);
    expect(all(".xd-step").map((e) => [e.dataset.kind, e.dataset.failed])).toEqual([["command", "true"]]);
    await click(all(".xd-step-head")[0]);
    expect(all(".xd-step pre").map((e) => e.textContent)).toEqual(["make", "boom"]);
    await click(named(t("xiumi-projects.delivery_steps_older")));
    expect(all(".xd-step-title").map((e) => e.textContent)).toEqual(["Please build", "make"]);
    expect(all(".xp-more")).toEqual([]);
    await click(named(t("xiumi-projects.delivery_steps_failed"), ".xd-filters button"));
    expect(all(".xd-step")).toHaveLength(1);
    await click(named(t("xiumi-projects.delivery_open_session"), ".xd-replay button"));
    expect(location.pathname).toContain("s1");
  });

  it("says why a session on an offline computer cannot be replayed", async () => {
    await open({ deliveries: { a: parts } }, t("xiumi-projects.delivery_tab_runs"));
    await click(all(".xd-run-head")[1]);
    expect(document.querySelector(".xd-replay [role=alert]")).toBeTruthy();
    expect(words()).toContain(t("xiumi-projects.delivery_run_archived"));
  });
});

describe("the changes", () => {
  const hunk = { old_start: 4, new_start: 4, header: "func a", lines: [" same", "-old", "+new", "\\ No newline"] };
  const diff = {
    state: "ok", source: "branch", base: "origin/main", base_hash: HEAD, branch: "feat", machine_id: "mac", session_id: "s1", added: 61, deleted: 1, recorded: { commits: [HEAD], prs: [] },
    files: [
      { path: "a.go", added: 1, deleted: 1, hunks: [hunk] },
      { path: "big.go", old_path: "large.go", added: 60, deleted: 0, deferred: true },
      { path: "key.pem", added: 1, deleted: 0, withheld: true },
    ],
  };

  it("draws the small files and reads a large one when it is opened", async () => {
    const hub = await open({ deliveries: { a: { diff, file: { ...diff, files: [{ path: "big.go", added: 60, deleted: 0, truncated: true, hunks: [{ old_start: 0, new_start: 1, lines: ["+whole"] }] }] } } } }, t("xiumi-projects.delivery_tab_diff"));
    expect(words()).toContain(HEAD.slice(0, 9));
    expect(all(".xd-file tr").map((e) => e.dataset.mark)).toEqual(["hunk", "same", "del", "add", "note"]);
    await click(named("large.go → big.go", ".xd-file-head"));
    const query = new URLSearchParams(deliveries(hub).at(-1));
    expect(Object.fromEntries(query)).toMatchObject({ include: "diff", source: "branch", base: HEAD, machine_id: "mac", session_id: "s1" });
    expect(query.getAll("path")).toEqual(["big.go", "large.go"]);
    expect(words()).toContain("+whole");
    expect(words()).toContain(t("xiumi-projects.delivery_file_truncated"));
    expect(words()).toContain(t("xiumi-projects.delivery_file_withheld"));
  });

  it("numbers both sides", () => {
    expect(rowsOf([hunk]).map((r) => [r.old, r.now])).toEqual([[undefined, undefined], [4, 4], [5, undefined], [undefined, 5], [undefined, undefined]]);
  });

  it.each([
    ["offline", "delivery_why_offline"],
    ["no_repo", "delivery_why_no_repo"],
    ["no_folder", "delivery_why_no_folder"],
    ["something new", "delivery_why_unavailable"],
    ["empty", "delivery_diff_empty"],
    ["unbound", "delivery_diff_unbound"],
  ])("still shows what was recorded when the diff is %s", async (why, key) => {
    await open({ deliveries: { a: { diff: { state: why, added: 0, deleted: 0, files: [], recorded: { branch: "feat", commits: [HEAD], pr_url: "https://example.com/pr/1", prs: [] } } } } }, t("xiumi-projects.delivery_tab_diff"));
    expect(words()).toContain(t(`xiumi-projects.${key}`));
    expect(words()).toContain("feat");
    expect(all(".xd-pull a").map((e) => e.getAttribute("href"))).toEqual(["https://example.com/pr/1"]);
  });
});

describe("the usage", () => {
  it("adds up the reworks and marks what is not counted, never as a zero", async () => {
    const usage = {
      partial: true, sessions_total: 2, sessions_counted: 1, tokens: tokens(1500), cost_usd: 1.25, cost_partial: true,
      runs: [
        { n: 1, role: "work", machine_id: "mac", session_id: "s1", state: "counted", tokens: tokens(1500), cost_usd: 1.25, cost_partial: false, models: [] },
        { n: 2, role: "review", machine_id: "mac", session_id: "s2", state: "missing", reason: "offline", tokens: null, cost_usd: null, cost_partial: false, models: [] },
      ],
      models: [{ model: "m-1", tokens: tokens(1000), cost_usd: 1.25 }, { model: "", tokens: tokens(500), cost_usd: null }],
    };
    await open({ deliveries: { a: { usage } } }, t("xiumi-projects.delivery_tab_usage"));
    expect(words()).toContain(t("xiumi-projects.delivery_usage_partial"));
    expect(words()).toContain(t("xiumi-projects.delivery_usage_covered", { counted: 1, total: 2 }));
    expect(words()).toContain(t("xiumi-projects.delivery_cost_least", { cost: "$1.25" }));
    const missing = document.querySelector("tr[data-state=missing]")!;
    expect(missing.textContent).toContain(t("xiumi-projects.delivery_run_review", { n: 2 }));
    expect(missing.textContent).toContain(t("xiumi-projects.delivery_run_not_counted", { reason: t("xiumi-projects.delivery_why_offline") }));
    expect([...missing.querySelectorAll("td")].map((e) => e.textContent)).toEqual(["–", "–", "–", "–", "–"]);
    expect(all(".xd-table tr").at(-1)!.textContent).toContain(t("xiumi-projects.delivery_cost_unknown"));
  });

  it("offers to try again when the numbers cannot be read", async () => {
    const hub = await open({ refuse: (a) => (a.query?.includes("usage") ? { status: 502, body: { error: "broken" } } : undefined) }, t("xiumi-projects.delivery_tab_usage"));
    expect(deliveries(hub).filter((q) => q.includes("usage"))).toHaveLength(1);
    await click(named(t("xiumi-projects.retry"), "[role=alert] button"));
    expect(deliveries(hub).filter((q) => q.includes("usage"))).toHaveLength(2);
  });
});

describe("the reviews", () => {
  const events = [
    { kind: "lifecycle", verdict: "created", at: "2026-03-01T00:00:00Z" },
    { kind: "review", verdict: "rework", by: "supervisor", round: 1, text: "Add a test", at: "2026-03-01T03:00:00Z", checks: [{ criterion: "Docs", met: false }, { criterion: "Build", met: true }] },
    { kind: "auto_review", verdict: "findings", by: "reviewer", count: 2, blocking: 1, text: "A leak", machine_id: "mac", session_id: "rv" },
    { kind: "decision", by: "owner", title: "Which way?", text: "Left", replaced: true },
    { kind: "note", by: "owner", text: "Looks close" },
  ];

  it("tells them in order", async () => {
    await open({ deliveries: { a: { reviews: { round: 1, events, partial: true } } } }, t("xiumi-projects.delivery_tab_reviews"));
    expect(all(".xd-event b").map((e) => e.textContent)).toEqual([t("xiumi-projects.event_created"), t("xiumi-projects.event_review_rework"), t("xiumi-projects.delivery_event_auto_review"), t("xiumi-projects.delivery_event_decision"), t("xiumi-projects.delivery_event_note")]);
    expect(all(".xd-unmet li").map((e) => e.textContent)).toEqual(["Docs"]);
    expect(words()).toContain(t("xiumi-projects.delivery_findings", { count: 2, blocking: 1 }));
    expect(words()).toContain(t("xiumi-projects.delivery_reviews_partial"));
    expect(words()).toContain(t("xiumi-projects.delivery_replaced"));
  });

  it("adds a note to the newest notes, once more after a clash", async () => {
    let clashes = 1;
    const hub = await open(
      { details: { a: { notes: "Goal", state_revision: 7 } as object }, refuse: (a) => (a.method === "PATCH" && clashes-- > 0 ? { status: 409, body: { error: "changed", code: "version_conflict" } } : undefined) },
      t("xiumi-projects.delivery_tab_reviews"),
    );
    const area = type(" Looks close \n");
    await submit(area);
    const wrote = `PATCH /tasks/a ${JSON.stringify({ notes: "Goal\n\n**Note 2026-03-10T12:00:00Z**\nLooks close", expected_version: 7 })}`;
    expect(writes(hub)).toEqual([wrote, wrote]);
    expect(area.value).toBe("");
    expect(deliveries(hub)).toHaveLength(2);
  });

  it.each([["left out", {}], ["0", { state_revision: 0 }]])("names the version it saw when that is %s", async (_, seen) => {
    const hub = await open({ details: { a: { notes: "Goal", ...seen } as object } }, t("xiumi-projects.delivery_tab_reviews"));
    await submit(type("Looks close"));
    expect(writes(hub)).toEqual([`PATCH /tasks/a ${JSON.stringify({ notes: "Goal\n\n**Note 2026-03-10T12:00:00Z**\nLooks close", expected_version: 0 })}`]);
  });

  it("keeps a note being written across tabs, and closes the field while it is saved", async () => {
    const hub = await open({}, t("xiumi-projects.delivery_tab_reviews"));
    const other = () => click(named(t("xiumi-projects.delivery_tab_summary"), "[role=tab]"));
    const back = () => click(named(t("xiumi-projects.delivery_tab_reviews"), "[role=tab]"));
    type("Looks close");
    await other();
    await back();
    expect(document.querySelector("textarea")!.value).toBe("Looks close");
    // a save that fails gives the words back
    hub.refuse = (a) => (a.method === "PATCH" ? { status: 503, body: { error: "away" } } : undefined);
    await submit(document.querySelector("textarea")!);
    expect(document.querySelector("textarea")!.disabled).toBe(false);
    expect(document.querySelector("textarea")!.value).toBe("Looks close");
    hub.refuse = undefined;
    const release = holdBack(hub, (a) => a.method === "PATCH");
    await submit(document.querySelector("textarea")!);
    expect(document.querySelector("textarea")!.disabled).toBe(true);
    await other();
    await back();
    expect(document.querySelector("textarea")!.disabled).toBe(true);
    await release();
    expect(document.querySelector("textarea")!.disabled).toBe(false);
    expect(document.querySelector("textarea")!.value).toBe("");
    expect(writes(hub)).toHaveLength(2);
  });

  it("does not take a note along to another task", async () => {
    await open({ tasks: [task("a"), task("b")], state: state({ projects: [newProject("p1")], task_meta: { a: { project_id: "p1" }, b: { project_id: "p1" } } }) }, t("xiumi-projects.delivery_tab_reviews"));
    type("Looks close");
    act(() => navigate(taskAddress("p1", "b")));
    await flush();
    await click(named(t("xiumi-projects.delivery_tab_reviews"), "[role=tab]"));
    expect(document.querySelector("textarea")!.value).toBe("");
  });
});

describe("a slow part", () => {
  it("never puts back what the overview was before it was read", async () => {
    const hub = await open({ deliveries: { a: { overview: { description: "Before" } } } });
    const release = holdBack(hub, (a) => Boolean(a.query?.includes("usage")));
    await click(named(t("xiumi-projects.delivery_tab_usage"), "[role=tab]"));
    hub.deliveries.a = { overview: { description: "After", task: { phase: "done" } }, reviews: { events: [{ kind: "note", by: "owner", text: "Added" }] } };
    await click(named(t("xiumi-projects.delivery_refresh")));
    await click(named(t("xiumi-projects.delivery_tab_summary"), "[role=tab]"));
    expect(words()).toContain("After");
    await release();
    expect(words()).toContain("After");
    expect(words()).not.toContain("Before");
    await click(named(t("xiumi-projects.delivery_tab_reviews"), "[role=tab]"));
    expect(all(".xd-event")).toHaveLength(1);
  });

  it("stops waiting for one manager's answer when another is chosen", async () => {
    const hub = fakeHub({ tasks: [task("a")], deliveries: { a: { runs: { total: 0, items: [] } } } });
    const release = holdBack(hub, (a) => Boolean(a.query));
    let reader!: DeliveryReader;
    const Probe = ({ manager }: { manager: string }) => {
      reader = useDelivery("a", manager, undefined);
      return null;
    };
    await act(async () => root.render(<Probe manager="one" />));
    act(() => reader.load("runs"));
    await flush();
    expect(reader.parts.runs.busy).toBe(true);
    await act(async () => root.render(<Probe manager="two" />));
    expect(reader.parts.runs).toEqual({ busy: false });
    act(() => reader.load("runs"));
    await release();
    expect(reader.parts.runs).toEqual({ busy: false, value: { total: 0, items: [] } });
  });
});

describe("the actions", () => {
  const ask = (over: object) => ({ a: { overview: { task: { ask: { verdict: "Ready", asked_at: "2026-03-09T00:00:00Z", ...over } } } } });

  it("accepts work that waits for a yes", async () => {
    const hub = await open({ deliveries: ask({}) });
    await click(named(t("xiumi-projects.delivery_accept")));
    expect(writes(hub)).toEqual(['POST /tasks/a/accept {"asked_at":"2026-03-09T00:00:00Z"}']);
  });

  it("sends a choice to the task's page", async () => {
    const hub = await open({ deliveries: ask({ outcome: "decide" }) });
    await click(named(t("xiumi-projects.delivery_answer")));
    expect(writes(hub)).toEqual([]);
    expect(location.pathname).toBe("/tasks/a");
  });

  it("finishes and reopens a task", async () => {
    const hub = await open({});
    await click(named(t("xiumi-projects.mark_done"), ".xd-actions button"));
    await click(named(t("xiumi-projects.reopen"), ".xd-actions button"));
    expect(writes(hub)).toEqual(['PATCH /tasks/a {"done":true}', 'PATCH /tasks/a {"done":false}']);
  });
});

describe("the words", () => {
  it("are all used, and the same in every language", () => {
    const here = join(process.cwd(), "src/views/xiumi-projects");
    const source = readdirSync(here).filter((f) => /\.tsx?$/.test(f) && !f.includes("test")).map((f) => readFileSync(join(here, f), "utf8")).join("\n");
    const sets = ["en", "ja", "zh-Hans"].map((l) => JSON.parse(readFileSync(join(process.cwd(), `src/i18n/locales/${l}/xiumi-projects.json`), "utf8")) as Record<string, string>);
    const keys = Object.keys(sets[0]).filter((k) => k.startsWith("delivery_"));
    for (const set of sets) expect(Object.keys(set).filter((k) => k.startsWith("delivery_"))).toEqual(keys);
    const stems = [...source.matchAll(/xiumi-projects\.(delivery_[a-z_]*)\$\{/g)].map((m) => m[1]);
    const values = new Set([...source.matchAll(/["\s{,]([a-z_]+)["\s:,]/g)].map((m) => m[1]));
    expect(keys.filter((k) => !source.includes(`xiumi-projects.${k}"`) && !stems.some((s) => k.startsWith(s) && values.has(k.slice(s.length))))).toEqual([]);
  });
});
