// The project view's own state on the hub, and the one copy of it every part of the page draws.
import { useEffect, useSyncExternalStore } from "react";
import { ApiError, api, credentialOwner, errorText } from "../../lib/api";
import { t } from "../../i18n";
import type { Project, ProjectsState, Repo, TaskMeta, ViewPrefs } from "./types";

const ROOT = "/xiumi/projects";
const PREFS_DELAY = 500;

interface Reply {
  id?: string;
  state: ProjectsState;
}

export interface ProjectEdit {
  name?: string;
  icon?: string;
  description?: string;
  folder_id?: string;
  position?: number;
  pinned?: boolean;
  archived?: boolean;
  direction_id?: string;
  root_todo_ids?: string[];
  repos?: Repo[];
}

export interface FolderEdit {
  name?: string;
  parent_id?: string;
  position?: number;
}

interface Held {
  owner: string;
  state?: ProjectsState;
  error?: string;
}

let held: Held = { owner: "" };
let reading: Promise<void> | null = null;
/** Choices not on the hub yet: an answer to another write must not take them back. */
let unsaved: ViewPrefs | undefined;
let prefsTimer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

const set = (next: Held) => {
  held = next;
  listeners.forEach((l) => l());
};

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

/** Another account's state is never shown, not even for the moment until its own is read. */
const current = (): Held => (held.owner === credentialOwner() ? held : (held = { owner: credentialOwner() }));

function accept(owner: string, reply: Reply): void {
  if (owner !== credentialOwner()) return;
  const state = current().state;
  if (state && reply.state.revision < state.revision) return;
  set({ owner, state: unsaved ? { ...reply.state, view_prefs: { ...reply.state.view_prefs, ...unsaved } } : reply.state });
}

/** What went wrong, in words: the two refusals only this feature has, else the hub's own. */
export function projectsError(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.body.code === "projects_unreadable") return t("xiumi-projects.error_unreadable");
    if (e.body.code === "folder_cycle") return t("xiumi-projects.error_cycle");
  }
  return errorText(e);
}

export function readProjects(): Promise<void> {
  const owner = credentialOwner();
  return (reading ??= api<Reply>(`${ROOT}/state`)
    .then(
      (reply) => accept(owner, reply),
      (e: unknown) => {
        if (owner === credentialOwner()) set({ ...current(), error: projectsError(e) });
      },
    )
    .finally(() => {
      reading = null;
    }));
}

async function write(method: "POST" | "PATCH" | "PUT" | "DELETE", path: string, json?: object): Promise<string> {
  const owner = credentialOwner();
  const reply = await api<Reply>(ROOT + path, { method, ...(json && { json }) });
  accept(owner, reply);
  return reply.id ?? "";
}

const enc = encodeURIComponent;

export const createFolder = (edit: FolderEdit & { name: string }) => write("POST", "/folders", edit);
export const editFolder = (id: string, edit: FolderEdit) => write("PATCH", `/folders/${enc(id)}`, edit);
export const deleteFolder = (id: string) => write("DELETE", `/folders/${enc(id)}`);
export const createProject = (edit: ProjectEdit & { name: string }) => write("POST", "", edit);
export const editProject = (id: string, edit: ProjectEdit) => write("PATCH", `/${enc(id)}`, edit);
export const deleteProject = (id: string) => write("DELETE", `/${enc(id)}`);

/** Saves what was set on a task. The page shows it at once; a refused change is read back from the hub. */
export async function editTaskMeta(id: string, edit: TaskMeta): Promise<void> {
  const state = current().state;
  if (state) set({ ...held, state: { ...state, task_meta: { ...state.task_meta, [id]: { ...state.task_meta[id], ...edit } } } });
  try {
    await write("PATCH", `/tasks/${enc(id)}/meta`, edit);
  } catch (e) {
    // the revision did not move, so only a fresh read can take the shown change back
    if (state && held.state && held.state.revision === state.revision) set({ ...held, state });
    throw e;
  }
}

/** Changes how the page is arranged, at once here and a moment later on the hub, so a run of clicks is one write. A
 *  refused write is not worth interrupting anyone: the choice stays for this visit. */
export function setPrefs(edit: ViewPrefs): void {
  const state = current().state;
  if (!state) return;
  set({ ...held, state: { ...state, view_prefs: { ...state.view_prefs, ...edit } } });
  unsaved = { ...unsaved, ...edit };
  clearTimeout(prefsTimer);
  const owner = held.owner;
  prefsTimer = setTimeout(() => {
    const prefs = owner === credentialOwner() && held.state?.view_prefs;
    unsaved = undefined;
    if (prefs) void write("PUT", "/prefs", prefs).catch(() => {});
  }, PREFS_DELAY);
}

/** The state, read when the page opens and again when its window comes back to the front. */
export function useProjects(): { state?: ProjectsState; error?: string } {
  const now = useSyncExternalStore(subscribe, current);
  useEffect(() => {
    void readProjects();
    const seen = () => {
      if (document.visibilityState === "visible") void readProjects();
    };
    document.addEventListener("visibilitychange", seen);
    return () => document.removeEventListener("visibilitychange", seen);
  }, [now.owner]);
  return now;
}

/** For tests: forgets what was read. */
export function resetProjects(): void {
  clearTimeout(prefsTimer);
  unsaved = undefined;
  reading = null;
  held = { owner: "" };
}

export const titleOfProject = (p: Pick<Project, "name" | "icon">): string => (p.icon ? `${p.icon} ${p.name}` : p.name);
