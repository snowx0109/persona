// The project view's own state on the hub, and the one copy of it every part of the page draws.
import { useEffect, useSyncExternalStore } from "react";
import { ApiError, api, credentialOwner, errorText } from "../../lib/api";
import { t } from "../../i18n";
import { byOrder } from "./model";
import type { Folder, Project, ProjectsState, Repo, TaskMeta, ViewPrefs, Workflow } from "./types";

const ROOT = "/xiumi/projects";
const WORKFLOWS = "/xiumi/workflows";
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
  default_workflow_id?: string;
}

/** An edit of a project that is there. Its lists replace the hub's whole, so they are only made from the ones it has. */
export type ProjectChange = Omit<ProjectEdit, "repos" | "root_todo_ids"> | ((now: Project) => ProjectEdit);

export interface FolderEdit {
  name?: string;
  parent_id?: string;
  position?: number;
}

/** An edit, or how to make it from what the hub holds once the writes before it on the same object are answered. */
type Later<T, E> = E | ((now: T) => E);

interface Held {
  owner: string;
  /** What the hub last said. */
  base?: ProjectsState;
  /** The same with what was set here since. */
  state?: ProjectsState;
  error?: string;
}

let held: Held = { owner: "" };
let reading: Promise<void> | null = null;
/** The read after a refused write, while it is under way. */
let recovering: Promise<void> | null = null;
/** How many answers were taken, so an answer knows whether another came in after its request left. */
let taken = 0;
/** View choices the hub has not confirmed. */
let unsaved: ViewPrefs | undefined;
let prefsTimer: ReturnType<typeof setTimeout> | undefined;
/** What was set on tasks and is not answered yet, oldest first. */
let setting: readonly { id: string; edit: TaskMeta }[] = [];
/** The last write under way for each address. */
const turns = new Map<string, Promise<unknown>>();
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

/** Forgets one account's state and everything it had under way. */
function restart(owner: string): Held {
  clearTimeout(prefsTimer);
  unsaved = undefined;
  setting = [];
  reading = null;
  recovering = null;
  turns.clear();
  return (held = { owner });
}

/** Another account's state is never shown, not even for the moment until its own is read. */
const current = (): Held => (held.owner === credentialOwner() ? held : restart(credentialOwner()));

function drawn(base: ProjectsState): ProjectsState {
  if (!unsaved && !setting.length) return base;
  const task_meta = { ...base.task_meta };
  for (const { id, edit } of setting) task_meta[id] = { ...task_meta[id], ...edit };
  return { ...base, task_meta, view_prefs: { ...base.view_prefs, ...unsaved } };
}

function redraw(): void {
  const now = current();
  if (now.base) set({ ...now, state: drawn(now.base) });
}

/** Takes an answer to a request that left when `taken` was `since`. Answers can overtake each other, so an older state
 *  is dropped when another answer came in meanwhile; when none did, the hub itself went back (a restored file). */
function accept(owner: string, reply: Reply, since: number): void {
  if (owner !== credentialOwner()) return;
  const { base } = current();
  if (base && reply.state.revision < base.revision && since !== taken) return;
  taken++;
  set({ owner, base: reply.state, state: drawn(reply.state) });
}

/** What went wrong, in words: the refusals only this feature has, else the hub's own. */
export function projectsError(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.body.code === "projects_unreadable") return t("xiumi-projects.error_unreadable");
    if (e.body.code === "folder_cycle") return t("xiumi-projects.error_cycle");
    if (e.body.code === "project_changed") return t("xiumi-projects.error_changed");
  }
  return errorText(e);
}

export function readProjects(): Promise<void> {
  const { owner } = current();
  if (reading) return reading;
  const since = taken;
  const read: Promise<void> = api<Reply>(`${ROOT}/state`)
    .then(
      (reply) => accept(owner, reply, since),
      (e: unknown) => {
        if (owner === credentialOwner()) set({ ...current(), error: projectsError(e) });
      },
    )
    .finally(() => {
      if (reading === read) reading = null;
    });
  return (reading = read);
}

/** Sends a write once the ones before it to the same address are answered, so the hub gets them in the order they were
 *  made. After a refusal the state is read again: what is shown may not be what the hub holds. An edit made from that
 *  state waits for this read. The write before it may have reached the hub although its answer was lost, and an edit
 *  made from the lists before that would conflict with this window's own. */
function write(method: "POST" | "PATCH" | "PUT" | "DELETE", path: string, json?: object | (() => object), root = ROOT): Promise<string> {
  const { owner } = current();
  const send = async (): Promise<string> => {
    if (typeof json === "function" && recovering) await recovering;
    if (owner !== credentialOwner()) throw new DOMException("The account changed", "AbortError");
    const since = taken;
    try {
      const reply = await api<Reply>(root + path, { method, ...(json && { json: typeof json === "function" ? json() : json }) });
      accept(owner, reply, since);
      return reply.id ?? "";
    } catch (e) {
      // a read already under way may have left before this write reached the hub
      if (owner === credentialOwner()) {
        const read: Promise<void> = (reading ? reading.then(readProjects) : readProjects()).finally(() => {
          if (recovering === read) recovering = null;
        });
        recovering = read;
      }
      throw e;
    }
  };
  const address = root + path;
  const before = turns.get(address);
  const turn = before ? before.then(send, send) : send();
  turns.set(address, turn);
  const done = () => {
    if (turns.get(address) === turn) turns.delete(address);
  };
  turn.then(done, done);
  return turn;
}

const enc = encodeURIComponent;

const later = <T extends { id: string }, E extends object>(list: "folders" | "projects", id: string, edit: Later<T, E>) =>
  typeof edit !== "function"
    ? edit
    : () => {
        const now = (current().base?.[list] as readonly { id: string }[] | undefined)?.find((x) => x.id === id);
        return now ? edit(now as T) : {}; // gone meanwhile: the hub says so
      };

export const createFolder = (edit: FolderEdit & { name: string }) => write("POST", "/folders", edit);
export const editFolder = (id: string, edit: Later<Folder, FolderEdit>) => write("PATCH", `/folders/${enc(id)}`, later<Folder, FolderEdit>("folders", id, edit));
export const deleteFolder = (id: string) => write("DELETE", `/folders/${enc(id)}`);
export const createProject = (edit: ProjectEdit & { name: string }) => write("POST", "", edit);
/** Lists go with the revision of the ones they were made from, so the hub refuses them when another window changed those. */
export const editProject = (id: string, edit: ProjectChange) =>
  write("PATCH", `/${enc(id)}`, later<Project, ProjectEdit & { expected_lists_revision?: string }>("projects", id, typeof edit !== "function" ? edit : (now) => {
    const made = edit(now);
    return now.lists_revision && (made.repos || made.root_todo_ids) ? { ...made, expected_lists_revision: now.lists_revision } : made;
  }));
export const deleteProject = (id: string) => write("DELETE", `/${enc(id)}`);

export type WorkflowEdit = Omit<Workflow, "id">;
export const createWorkflow = (edit: WorkflowEdit) => write("POST", "", edit, WORKFLOWS);
export const editWorkflow = (id: string, edit: WorkflowEdit) => write("PATCH", `/${enc(id)}`, edit, WORKFLOWS);
export const deleteWorkflow = (id: string) => write("DELETE", `/${enc(id)}`, undefined, WORKFLOWS);

/** Where a folder or project stands among those beside it, in what the hub last said. */
export function placeOf(list: "folders" | "projects", id: string): number {
  const all: readonly (Folder | Project)[] = current().base?.[list] ?? [];
  const parent = (x: Partial<Folder & Project> | undefined) => x?.parent_id || x?.folder_id || "";
  const at = parent(all.find((x) => x.id === id));
  return all.filter((x) => parent(x) === at).sort(byOrder).findIndex((x) => x.id === id);
}

/** Saves what was set on a task. The page shows it at once, and until the hub answers no other answer hides it. */
export async function editTaskMeta(id: string, edit: TaskMeta): Promise<void> {
  const one = { id, edit };
  const sent = write("PATCH", `/tasks/${enc(id)}/meta`, edit);
  setting = [...setting, one];
  redraw();
  try {
    await sent;
  } finally {
    setting = setting.filter((x) => x !== one);
    redraw();
  }
}

/** Changes how the page is arranged, at once here and a moment later on the hub, so a run of clicks is one write. A
 *  refused write is not worth interrupting anyone: the choice stays for this visit. */
export function setPrefs(edit: ViewPrefs): void {
  const { owner, state } = current();
  if (!state) return;
  unsaved = { ...unsaved, ...edit };
  redraw();
  clearTimeout(prefsTimer);
  prefsTimer = setTimeout(() => {
    const sent = unsaved;
    if (!sent || owner !== credentialOwner()) return;
    void write("PUT", "/prefs", () => ({ ...current().base?.view_prefs, ...sent })).then(
      () => {
        if (unsaved === sent) unsaved = undefined;
        redraw();
      },
      () => {},
    );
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
  restart("");
}

export const titleOfProject = (p: Pick<Project, "name" | "icon">): string => (p.icon ? `${p.icon} ${p.name}` : p.name);
