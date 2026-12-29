// The wire shapes of /api/v1/xiumi/projects (server/internal/xiumiprojects).

export interface Folder {
  id: string;
  name: string;
  parent_id?: string;
  order: number;
}

export interface Repo {
  machine_id: string;
  path: string;
}

export interface Project {
  id: string;
  name: string;
  icon?: string;
  description?: string;
  folder_id?: string;
  order: number;
  pinned?: boolean;
  archived_at?: string;
  direction_id?: string;
  root_todo_ids: string[];
  repos: Repo[];
}

/** What the user set on one task. No `project_id`: its project follows its parents and direction. */
export interface TaskMeta {
  project_id?: string;
  start_date?: string;
  due_date?: string;
}

export const LAYOUTS = ["board", "table", "swimlane", "gantt"] as const;
export const GROUPS = ["none", "phase", "priority", "machine"] as const;
export const LANES = ["priority", "machine", "parent", "project"] as const;
export const SORTS = ["title", "phase", "priority", "machine", "start", "due", "updated"] as const;
export const SCALES = ["day", "week"] as const;
export type Layout = (typeof LAYOUTS)[number];
export type Group = (typeof GROUPS)[number];
export type Lane = (typeof LANES)[number];
export type Sort = (typeof SORTS)[number];
export type Scale = (typeof SCALES)[number];

export interface ViewPrefs {
  layout?: Layout;
  group?: Group;
  lane?: Lane;
  sort?: Sort;
  sort_desc?: boolean;
  scale?: Scale;
  show_archived?: boolean;
  /** The folders folded in the tree. */
  collapsed?: string[];
}

export interface ProjectsState {
  schema_version: number;
  /** Grows with every write, so a late answer never replaces a newer one. */
  revision: number;
  folders: Folder[];
  projects: Project[];
  task_meta: Record<string, TaskMeta>;
  view_prefs: ViewPrefs;
}

/** The two places that are not projects: every task, and the tasks in no project. */
export const ALL = "all";
export const UNFILED = "unfiled";
/** The stored project of a task taken out of every project by hand. */
export const NO_PROJECT = "-";
