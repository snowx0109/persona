// The hub these tests talk to: /api/v1/xiumi/projects and the Core Task routes the page reads, over plain objects.
import { vi } from "vitest";
import type { TaskDetailsResponse, TaskSummary, TaskTimeline } from "../../features/tasks";
import type { Project, ProjectsState, ViewPrefs, Workflow } from "./types";
import { notStarted, offered, running } from "./workflow.test-fixture";
import type { WorkflowRun } from "./workflow";

export const task = (id: string, over: Record<string, unknown> = {}): TaskSummary =>
  ({ id, title: `Task ${id}`, phase: "idle", priority: "normal", created_at: "2026-03-02T09:00:00Z", updated_at: "2026-03-05T09:00:00Z", kind: "task", ...over }) as unknown as TaskSummary;

export const newProject = (id: string, over: Partial<Project> = {}): Project => ({ id, name: `Project ${id}`, order: 0, root_todo_ids: [], repos: [], ...over });

export const state = (over: Partial<ProjectsState> = {}): ProjectsState => ({ schema_version: 1, revision: 1, folders: [], projects: [], task_meta: {}, workflows: [], view_prefs: {}, ...over });

export interface Asked {
  method: string;
  path: string;
  query?: string;
  body?: Record<string, unknown>;
}

export interface FakeHub {
  state: ProjectsState;
  tasks: TaskSummary[];
  details: Record<string, Partial<TaskDetailsResponse["task"]> & { blocks?: { id: string; title: string }[] }>;
  timelines: Record<string, TaskTimeline["events"]>;
  /** Answers of a task's delivery, by task: what every one has, and each part by its name. */
  deliveries: Record<string, { overview?: object; reviews?: object; runs?: object; usage?: object; diff?: object; file?: object }>;
  /** What each task's workflow answers; a task not named here has none. */
  runs: Record<string, WorkflowRun>;
  /** Pages of a session's items, by "machine/session", the newest first. */
  items: Record<string, object[]>;
  asked: Asked[];
  /** The hub is from before `lists_revision`: it sends none and refuses the field that goes with it. */
  old?: boolean;
  /** Holds the answer to a request back until it resolves; when it rejects, the answer is lost. */
  hold?: (asked: Asked) => Promise<void> | undefined;
  /** Answers a write in place of the default one. */
  refuse?: (asked: Asked) => { status: number; body: unknown } | undefined;
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
/** What the hub sends back for stored view choices: Go leaves empty ones out, a chosen sort direction never. */
const sentPrefs = (prefs: ViewPrefs): ViewPrefs =>
  Object.fromEntries(Object.entries(prefs).filter(([key, value]) => key === "sort_desc" || (Array.isArray(value) ? value.length : value)));

const without = (from: object | undefined, name: string): object => Object.fromEntries(Object.entries(from ?? {}).filter(([key]) => key !== name));

const listsRevision = (p: Project) => JSON.stringify([p.root_todo_ids, p.repos]);

const PROJECTS = "/api/v1/xiumi/projects";
const WORKFLOWS = "/api/v1/xiumi/workflows";

export function fakeHub(over: Partial<FakeHub> = {}): FakeHub {
  const revisions: string[] = [];
  /** The revision of the task list: another one for every other content. */
  const revision = () => {
    const now = JSON.stringify(hub.tasks);
    if (!revisions.includes(now)) revisions.push(now);
    return `W/"tr-${revisions.indexOf(now)}"`;
  };
  const hub: FakeHub = { state: state(), tasks: [], details: {}, timelines: {}, deliveries: {}, runs: {}, items: {}, asked: [], ...over };
  const sent = (now: ProjectsState): ProjectsState => (hub.old ? now : { ...now, projects: now.projects.map((p) => ({ ...p, lists_revision: listsRevision(p) })) });
  const answer = (path: string, query: URLSearchParams, method: string, body?: Record<string, unknown>, held?: string | null) => {
    if (path.startsWith(PROJECTS)) {
      if (method === "GET") return json({ state: sent(hub.state) });
      const { expected_lists_revision: expected, ...edit } = body ?? {};
      if (hub.old && expected !== undefined) return json({ error: "unknown field", code: "invalid_request" }, 400);
      const next = structuredClone(hub.state);
      next.revision++;
      const meta = /\/tasks\/(.+)\/meta$/.exec(path)?.[1];
      const folder = /\/folders\/(.+)$/.exec(path)?.[1];
      const one = next.projects.find((p) => path === `${PROJECTS}/${p.id}`);
      let id: string | undefined;
      if (meta) next.task_meta[meta] = { ...next.task_meta[meta], ...body };
      else if (path.endsWith("/prefs")) next.view_prefs = sentPrefs(body as ViewPrefs);
      else if (path.endsWith("/folders")) next.folders.push({ order: next.folders.length, ...body, id: (id = "fld_new") } as ProjectsState["folders"][number]);
      else if (folder) next.folders = method === "DELETE" ? next.folders.filter((f) => f.id !== folder) : next.folders.map((f) => (f.id === folder ? { ...f, ...body } : f));
      else if (path === PROJECTS) next.projects.push(newProject((id = "prj_new"), body));
      else if (method === "DELETE") next.projects = next.projects.filter((p) => p !== one);
      else if (one && expected !== undefined && expected !== listsRevision(one)) return json({ error: "changed", code: "project_changed" }, 409);
      else if (one) Object.assign(one, edit, "archived" in (body ?? {}) ? { archived_at: body?.archived ? "2026-03-09T00:00:00Z" : undefined } : {});
      hub.state = next;
      return json({ id, state: sent(next) });
    }
    if (path.startsWith(WORKFLOWS)) {
      if (method === "GET") return json(offered({ workflows: [...offered().workflows, ...hub.state.workflows] }));
      const id = method === "POST" ? "wf_new" : path.slice(WORKFLOWS.length + 1);
      const workflows = hub.state.workflows.filter((w) => w.id !== id);
      if (method !== "DELETE") workflows.push({ ...hub.state.workflows.find((w) => w.id === id), ...body, id } as Workflow);
      hub.state = { ...hub.state, revision: hub.state.revision + 1, workflows, projects: hub.state.projects.map((p) => (method === "DELETE" && p.default_workflow_id === id ? { ...p, default_workflow_id: undefined } : p)) };
      return json({ id, state: sent(hub.state) });
    }
    const flow = /^\/api\/v1\/xiumi\/tasks\/([^/]+)\/workflow(\/start)?$/.exec(path);
    if (flow) {
      if (flow[2]) hub.runs = { ...hub.runs, [flow[1]]: running({ task_id: flow[1] }) };
      return json(hub.runs[flow[1]] ?? notStarted({ task_id: flow[1] }));
    }
    if (/^\/api\/v1\/(tasks|todos)\/[^/]+\/pipeline\//.test(path)) return json({ pipeline: { stages: [] } });
    if (path === "/api/v1/tasks/revision") {
      const now = revision();
      const headers = { ETag: now, "X-Persona-Tasks-Revision": now };
      return held === now ? new Response(null, { status: 304, headers }) : json({ revision: now }, 200, headers);
    }
    if (path === "/api/v1/tasks") {
      const isClosed = (x: TaskSummary) => x.phase === "done" || x.phase === "cancelled";
      const found = hub.tasks.filter((x) => isClosed(x) === (query.get("filter") === "closed")).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
      const from = Number(query.get("cursor") ?? 0);
      const to = from + Number(query.get("limit") ?? 50);
      const closed = hub.tasks.filter(isClosed).length;
      const counts = { open: hub.tasks.length - closed, closed, needs_you: 0 };
      return json({ tasks: found.slice(from, to), counts, ...(to < found.length && { next_cursor: String(to) }) }, 200, { "X-Persona-Tasks-Revision": revision() });
    }
    const delivered = /^\/api\/v1\/xiumi\/tasks\/([^/]+)\/delivery$/.exec(path)?.[1];
    if (delivered) {
      const row = hub.tasks.find((x) => x.id === delivered);
      const { overview, reviews, file, ...parts } = hub.deliveries[delivered] ?? {};
      if (!row && !overview) return json({ error: "no such task", code: "task_not_found" }, 404);
      const include = query.get("include");
      const part = query.has("path") ? { diff: file } : include ? { [include]: parts[include as keyof typeof parts] } : {};
      return json({
        overview: { task: { ...row, ...(overview as { task?: object } | undefined)?.task }, description: "", criteria: [], ...without(overview, "task") },
        reviews: { round: 0, events: [], ...reviews },
        ...part,
      });
    }
    const session = /^\/api\/v1\/sessions\/([^/]+)\/([^/]+)\/items$/.exec(path);
    if (session) {
      const pages = hub.items[`${session[1]}/${session[2]}`] ?? [];
      const before = query.get("before_seq");
      const page = pages[before === null ? 0 : pages.findIndex((p) => (p as { items: { seq: number }[] }).items[0]?.seq < Number(before))];
      return page ? json(page) : json({ error: "offline", code: "machine_offline" }, 503);
    }
    const [, id, part] = /^\/api\/v1\/tasks\/([^/]+)(\/timeline)?$/.exec(path) ?? [];
    const found = hub.tasks.find((x) => x.id === id);
    if (found && part) return json({ events: hub.timelines[id] ?? [] });
    if (found && method === "PATCH") {
      const done_at = body?.done ? "2026-03-10T09:00:00Z" : undefined;
      hub.tasks = hub.tasks.map((x) => (x.id === id ? { ...x, phase: done_at ? "done" : "idle", done_at } : x));
      return json({ task: { ...found, done_at } });
    }
    if (found) return json({ task: { ...found, ...hub.details[id] }, blocks: hub.details[id]?.blocks ?? [] });
    return json({});
  };
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const url = new URL(input, "http://hub.example.com");
    const asked: Asked = { method: init?.method ?? "GET", path: url.pathname, ...(url.search && { query: url.search }), ...(typeof init?.body === "string" && { body: JSON.parse(init.body) as Record<string, unknown> }) };
    hub.asked.push(asked);
    const no = hub.refuse?.(asked);
    const reply = no ? json(no.body, no.status) : answer(asked.path, url.searchParams, asked.method, asked.body, new Headers(init?.headers).get("If-None-Match"));
    await hub.hold?.(asked);
    return reply;
  });
  return hub;
}

export const writes = (hub: FakeHub): string[] => hub.asked.filter((a) => a.method !== "GET").map((a) => `${a.method} ${a.path.replace(PROJECTS, "").replace("/api/v1", "")} ${JSON.stringify(a.body ?? null)}`);
