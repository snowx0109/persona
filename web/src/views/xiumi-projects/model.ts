// Which project a task is in, how far a project is, and the orders and groups the views draw. Pure: no reads, no clock.
import type { CoreTaskPhase, TaskSummary } from "../../features/tasks";
import { ALL, NO_PROJECT, UNFILED, type Folder, type Group, type Lane, type Project, type ProjectsState, type Sort, type TaskMeta } from "./types";

/** The board's columns, in the order work moves through them. Cancelled tasks have none. */
export const BOARD_PHASES = ["idle", "working", "waiting", "needs_you", "pending_review", "done"] as const satisfies readonly CoreTaskPhase[];
const PHASE_ORDER: readonly CoreTaskPhase[] = [...BOARD_PHASES, "cancelled"];
export const PRIORITIES = ["high", "normal", "low"] as const;
export type Priority = (typeof PRIORITIES)[number];

/** A task as the views draw it: the hub's own summary, its project here and what its details added. */
export interface Row {
  task: TaskSummary;
  project?: string;
  meta: TaskMeta;
  machine?: string;
  model?: string;
  /** Its details are not read, so whether it has a machine is not known. */
  unread?: boolean;
}

/** The keys of the rows without a value, and of those whose value is not known. */
export const NONE = "-";
export const UNREAD = "?";

export const machineKey = (r: Row): string => r.machine ?? (r.unread ? UNREAD : NONE);

/** A priority this app does not know sorts and groups as normal, which is what an absent one means. */
export const priorityOf = (task: TaskSummary): Priority => PRIORITIES.find((p) => p === task.priority) ?? "normal";

export const phaseOf = (task: TaskSummary): CoreTaskPhase => PHASE_ORDER.find((p) => p === task.phase) ?? "idle";

export const byOrder = (a: { order: number; id: string }, b: { order: number; id: string }) => a.order - b.order || (a.id < b.id ? -1 : 1);

/**
 * Finds each task's project: the one set by hand, else the project of the nearest parent (or the task itself) that is
 * a project's root task, else the project bound to the task's direction. undefined: in no project. A project that was
 * archived still owns its tasks, but one in use wins when both claim the same root or direction.
 */
export function projectResolver(state: ProjectsState, tasks: ReadonlyMap<string, TaskSummary>): (task: TaskSummary) => string | undefined {
  const known = new Set<string>();
  const byRoot = new Map<string, string>();
  const byDirection = new Map<string, string>();
  const claim = (map: Map<string, string>, key: string, project: string) => {
    if (key && !map.has(key)) map.set(key, project);
  };
  for (const p of [...state.projects].sort((a, b) => Number(Boolean(a.archived_at)) - Number(Boolean(b.archived_at)) || byOrder(a, b))) {
    known.add(p.id);
    for (const id of p.root_todo_ids) claim(byRoot, id, p.id);
    claim(byDirection, p.direction_id ?? "", p.id);
  }
  return (task) => {
    const chosen = state.task_meta[task.id]?.project_id;
    if (chosen === NO_PROJECT) return undefined;
    if (chosen && known.has(chosen)) return chosen;
    const seen = new Set<string>();
    for (let id: string | undefined = task.id; id && !seen.has(id); id = tasks.get(id)?.part_of) {
      seen.add(id);
      const found = byRoot.get(id);
      if (found) return found;
    }
    for (const direction of [task.effective_direction_id, task.supervisor, task.origin]) {
      const found = direction && byDirection.get(direction);
      if (found) return found;
    }
    return undefined;
  };
}

export const inPlace = (place: string, project: string | undefined): boolean => (place === ALL ? true : place === UNFILED ? !project : project === place);

export interface Progress {
  total: number;
  done: number;
  cancelled: number;
  percent: number;
  phases: Record<CoreTaskPhase, number>;
}

/** How far some tasks are. Cancelled ones are no part of the work, and nothing left to count is 0 %. */
export function progressOf(tasks: Iterable<TaskSummary>): Progress {
  const phases: Record<CoreTaskPhase, number> = { idle: 0, working: 0, waiting: 0, needs_you: 0, pending_review: 0, done: 0, cancelled: 0 };
  let total = 0;
  for (const task of tasks) {
    total++;
    phases[phaseOf(task)]++;
  }
  const counted = total - phases.cancelled;
  return { total, done: phases.done, cancelled: phases.cancelled, percent: counted ? Math.floor((phases.done / counted) * 100) : 0, phases };
}

export interface TreeFolder {
  folder: Folder;
  folders: TreeFolder[];
  projects: Project[];
}

export interface Tree {
  pinned: Project[];
  folders: TreeFolder[];
  projects: Project[];
}

/** The sidebar's tree. A pinned project stands at the top instead of in its folder. */
export function treeOf(state: ProjectsState, showArchived: boolean): Tree {
  const projects = state.projects.filter((p) => showArchived || !p.archived_at).sort(byOrder);
  const folders = [...state.folders].sort(byOrder);
  const inside = (parent: string, above: ReadonlySet<string>): TreeFolder[] =>
    folders
      .filter((f) => (f.parent_id ?? "") === parent && !above.has(f.id))
      .map((folder) => ({
        folder,
        folders: inside(folder.id, new Set([...above, folder.id])),
        projects: projects.filter((p) => !p.pinned && p.folder_id === folder.id),
      }));
  return { pinned: projects.filter((p) => p.pinned), folders: inside("", new Set()), projects: projects.filter((p) => !p.pinned && !p.folder_id) };
}

/** Whether folder `id` is `ancestor` or below it. */
export function isWithin(folders: readonly Folder[], id: string | undefined, ancestor: string): boolean {
  for (let at = id, left = folders.length; at && left >= 0; left--) {
    if (at === ancestor) return true;
    at = folders.find((f) => f.id === at)?.parent_id;
  }
  return false;
}

/** What dropping a task on another column does. The hub works every phase but these two out from the task's Agent and
 *  its open questions, so nobody can set one. */
export type PhaseMove = "none" | "complete" | "reopen" | "guarded" | "derived";

export function phaseMove(task: TaskSummary, to: CoreTaskPhase): PhaseMove {
  const from = phaseOf(task);
  if (from === to) return "none";
  if (to === "done") return from === "cancelled" ? "derived" : task.close_guard ? "guarded" : "complete";
  if (to === "idle" && (from === "done" || from === "cancelled")) return "reopen";
  return "derived";
}

export interface Filters {
  text: string;
  phase: "" | CoreTaskPhase;
  priority: "" | Priority;
  /** A machine's id, NONE or UNREAD. */
  machine: string;
}

export const NO_FILTERS: Filters = { text: "", phase: "", priority: "", machine: "" };

export function matches(row: Row, f: Filters): boolean {
  const words = f.text.trim().toLocaleLowerCase();
  return (
    (!words || row.task.title.toLocaleLowerCase().includes(words)) &&
    (!f.phase || phaseOf(row.task) === f.phase) &&
    (!f.priority || priorityOf(row.task) === f.priority) &&
    (!f.machine || machineKey(row) === f.machine)
  );
}

type Span = (row: Row) => { start: string; end: string };

/** Rows in the chosen order. A row without the value comes last either way. */
export function sortRows(rows: readonly Row[], sort: Sort, desc: boolean, span: Span, machineName: (id: string) => string): Row[] {
  const value = (r: Row): string | number | undefined => {
    switch (sort) {
      case "title":
        return r.task.title.toLocaleLowerCase();
      case "phase":
        return PHASE_ORDER.indexOf(phaseOf(r.task));
      case "priority":
        return PRIORITIES.indexOf(priorityOf(r.task));
      case "machine":
        return r.machine && machineName(r.machine).toLocaleLowerCase();
      case "start":
        return span(r).start;
      case "due":
        return span(r).end;
      case "updated":
        return Date.parse(r.task.updated_at) || undefined;
    }
  };
  return rows
    .map((row) => ({ row, v: value(row) }))
    .sort((a, b) => {
      if (a.v === undefined || b.v === undefined) return Number(a.v === undefined) - Number(b.v === undefined);
      const order = typeof a.v === "string" && typeof b.v === "string" ? a.v.localeCompare(b.v) : Number(a.v) - Number(b.v);
      return (desc ? -order : order) || (a.row.task.id < b.row.task.id ? -1 : 1);
    })
    .map((x) => x.row);
}

export interface Bucket {
  key: string;
  rows: Row[];
}

/** Rows by one of their values, the known values in their own order and the rest by first appearance; NONE and then UNREAD end them. */
export function bucketsOf(rows: readonly Row[], by: Exclude<Group, "none"> | Lane): Bucket[] {
  const keyOf = (r: Row): string => {
    switch (by) {
      case "phase":
        return phaseOf(r.task);
      case "priority":
        return priorityOf(r.task);
      case "machine":
        return machineKey(r);
      case "parent":
        return r.task.part_of ?? NONE;
      case "project":
        return r.project ?? NONE;
    }
  };
  const buckets = new Map<string, Row[]>();
  for (const r of rows) {
    const key = keyOf(r);
    const held = buckets.get(key);
    if (held) held.push(r);
    else buckets.set(key, [r]);
  }
  const fixed: readonly string[] = by === "phase" ? PHASE_ORDER : by === "priority" ? PRIORITIES : [];
  const rank = (key: string) => (key === UNREAD ? Infinity : key === NONE ? Number.MAX_SAFE_INTEGER : fixed.indexOf(key));
  return [...buckets].map(([key, held]) => ({ key, rows: held })).sort((a, b) => (rank(a.key) === rank(b.key) ? 0 : rank(a.key) - rank(b.key)));
}
