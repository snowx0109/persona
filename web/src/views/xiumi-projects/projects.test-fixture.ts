// The hub these tests talk to: /api/v1/xiumi/projects and the Core Task routes the page reads, over plain objects.
import { vi } from "vitest";
import type { TaskDetailsResponse, TaskSummary, TaskTimeline } from "../../features/tasks";
import type { Project, ProjectsState, ViewPrefs } from "./types";

export const task = (id: string, over: Record<string, unknown> = {}): TaskSummary =>
  ({ id, title: `Task ${id}`, phase: "idle", priority: "normal", created_at: "2026-03-02T09:00:00Z", updated_at: "2026-03-05T09:00:00Z", kind: "task", ...over }) as unknown as TaskSummary;

export const newProject = (id: string, over: Partial<Project> = {}): Project => ({ id, name: `Project ${id}`, order: 0, root_todo_ids: [], repos: [], ...over });

export const state = (over: Partial<ProjectsState> = {}): ProjectsState => ({ schema_version: 1, revision: 1, folders: [], projects: [], task_meta: {}, view_prefs: {}, ...over });

export interface Asked {
  method: string;
  path: string;
  body?: Record<string, unknown>;
}

export interface FakeHub {
  state: ProjectsState;
  tasks: TaskSummary[];
  details: Record<string, Partial<TaskDetailsResponse["task"]> & { blocks?: { id: string; title: string }[] }>;
  timelines: Record<string, TaskTimeline["events"]>;
  asked: Asked[];
  /** Holds the answer to a request back until it resolves. */
  hold?: (asked: Asked) => Promise<void> | undefined;
  /** Answers a write in place of the default one. */
  refuse?: (asked: Asked) => { status: number; body: unknown } | undefined;
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
/** What the hub sends back for stored view choices: Go leaves empty ones out, a chosen sort direction never. */
const sentPrefs = (prefs: ViewPrefs): ViewPrefs =>
  Object.fromEntries(Object.entries(prefs).filter(([key, value]) => key === "sort_desc" || (Array.isArray(value) ? value.length : value)));

const PROJECTS = "/api/v1/xiumi/projects";

export function fakeHub(over: Partial<FakeHub> = {}): FakeHub {
  const hub: FakeHub = { state: state(), tasks: [], details: {}, timelines: {}, asked: [], ...over };
  const answer = (path: string, query: URLSearchParams, method: string, body?: Record<string, unknown>) => {
    if (path.startsWith(PROJECTS)) {
      if (method === "GET") return json({ state: hub.state });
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
      else if (one) Object.assign(one, body, "archived" in (body ?? {}) ? { archived_at: body?.archived ? "2026-03-09T00:00:00Z" : undefined } : {});
      hub.state = next;
      return json({ id, state: next });
    }
    if (path === "/api/v1/tasks/revision") return json({ revision: "1" });
    if (path === "/api/v1/tasks") {
      const closed = query.get("filter") === "closed";
      return json({ tasks: hub.tasks.filter((x) => (x.phase === "done" || x.phase === "cancelled") === closed), total: hub.tasks.length });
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
    const asked: Asked = { method: init?.method ?? "GET", path: url.pathname, ...(typeof init?.body === "string" && { body: JSON.parse(init.body) as Record<string, unknown> }) };
    hub.asked.push(asked);
    const no = hub.refuse?.(asked);
    const reply = no ? json(no.body, no.status) : answer(asked.path, url.searchParams, asked.method, asked.body);
    await hub.hold?.(asked);
    return reply;
  });
  return hub;
}

export const writes = (hub: FakeHub): string[] => hub.asked.filter((a) => a.method !== "GET").map((a) => `${a.method} ${a.path.replace(PROJECTS, "").replace("/api/v1", "")} ${JSON.stringify(a.body ?? null)}`);
