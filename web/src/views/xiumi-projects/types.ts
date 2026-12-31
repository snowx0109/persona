// The wire shapes of /api/v1/xiumi/projects (server/internal/xiumiprojects).
import type { RoleStageContract, RoleStageKind } from "../../lib/role-pipeline";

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
  /** The workflow offered first for its tasks. */
  default_workflow_id?: string;
  /** Names what `root_todo_ids` and `repos` hold; a hub from before it sends none. */
  lists_revision?: string;
}

export interface WorkflowStage {
  id: string;
  name: string;
  kind: RoleStageKind;
  /** The @slug of a collaboration role, which brings the Agent and the model. */
  role: string;
  readonly: boolean;
  /** What the stage must hand on before the next one starts. */
  contract: RoleStageContract;
  /** Where the verdict "changes" sends the work. */
  on_reject_stage_id?: string;
  /** Its instructions; none means the hub's own for the kind. */
  prompt?: string;
}

export interface Workflow {
  id: string;
  name: string;
  description?: string;
  stages: WorkflowStage[];
  max_rework_rounds: number;
  require_owner_acceptance: boolean;
}

/** What the user set on one task. No `project_id`: its project follows its parents and direction. */
export interface TaskMeta {
  project_id?: string;
  start_date?: string;
  due_date?: string;
  /** What the workflow it was last started on here said then. */
  workflow_run?: { require_owner_acceptance: boolean };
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
  /** The owner's own workflows; the built-in ones are not among them. */
  workflows: Workflow[];
  view_prefs: ViewPrefs;
}

/** The two places that are not projects: every task, and the tasks in no project. */
export const ALL = "all";
export const UNFILED = "unfiled";
/** The stored project of a task taken out of every project by hand. */
export const NO_PROJECT = "-";
