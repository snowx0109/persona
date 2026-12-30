// Workflows as the hub keeps and runs them: the templates of GET /api/v1/xiumi/workflows and one task's run at
// GET /api/v1/xiumi/tasks/{id}/workflow. The hub settles every state and action; the page only has words for them.
import { useCallback, useEffect, useRef, useState } from "react";
import type { TaskSummary } from "../../features/tasks";
import { t } from "../../i18n";
import { ApiError, api, errorText } from "../../lib/api";
import { MANAGER_HEADER } from "../../lib/manager-choice";
import { announceRolePipelineChange, ROLE_PIPELINE_CHANGED_EVENT, type CollaborationRole, type RolePipelineRecoveryKind, type RoleStageContract, type RoleStageKind } from "../../lib/role-pipeline";
import { projectsError, readProjects } from "./api";
import type { ProjectsState, TaskMeta, Workflow, WorkflowStage } from "./types";

export const KINDS: readonly RoleStageKind[] = ["investigate", "design", "implement", "verify", "review", "custom"];
export const CONTRACTS = ["commit", "artifact", "verdict", "summary"] as const satisfies readonly (keyof RoleStageContract)[];
/** The limits the hub holds a workflow to. */
export const MAX_NAME = 200;
export const MAX_STAGES = 6;
export const MAX_REWORKS = 10;

/** The built-in workflows, in the order they are offered. They have names in every language; the hub's are English. */
const BUILTINS = ["standard", "strict", "quick"] as const;
const builtinId = (name: (typeof BUILTINS)[number]): string => `wf_builtin_${name}`;
const builtin = (id: string | undefined) => BUILTINS.find((b) => builtinId(b) === id);

export interface OfferedStage extends WorkflowStage {
  /** The role a start would use now: another one when `role` is gone or cannot do the stage, none when none can. */
  runs_as?: string;
}

export interface OfferedWorkflow extends Workflow {
  builtin?: boolean;
  stages: OfferedStage[];
}

export interface WorkflowList {
  workflows: OfferedWorkflow[];
  roles: CollaborationRole[];
  /** Why there are no roles; absent when there are. */
  roles_missing?: string;
}

export type StageState = "pending" | "running" | "passed" | "rejected" | "waiting_owner" | "cancelled";
export type RunState = "not_started" | "waiting_agent" | "running" | "paused" | "blocked" | "reviewing" | "waiting_owner" | "completed" | "cancelled" | "unavailable";

export interface RunStage {
  id: string;
  name?: string;
  kind: RoleStageKind;
  role: string;
  readonly?: boolean;
  contract: RoleStageContract;
  state: StageState;
  current?: boolean;
  session?: { machine_id: string; session_id: string };
  agent?: string;
  model?: string;
  reworks?: number;
  rejections?: number;
  verdict?: string;
  head?: string;
  artifact?: string;
  summary?: string;
  findings?: string[];
  at?: string;
}

export interface WorkflowRun {
  task_id: string;
  state: RunState;
  reason?: string;
  detail?: string;
  workflow?: { id: string; name: string; builtin?: boolean };
  revision?: number;
  rounds: number;
  max_rounds: number;
  stages: RunStage[];
  /** `closed`: the task was closed without the owner's acceptance, by its supervisor or by the hub itself. */
  gate?: { state: StageState | "closed"; checking?: boolean; by_supervisor?: boolean };
  next?: { to: "stage" | "owner" | "finish"; stage?: string; reject_to?: "stage" | "owner"; reject_stage?: string };
  actions: ("start" | "resume" | "cancel" | "dispatch")[];
  recover: RolePipelineRecoveryKind[];
  has_agent?: boolean;
  agent_error?: string;
  available?: WorkflowList;
}

export const kindLabel = (kind: RoleStageKind): string => t(`role-pipeline.kind_${kind}`);

export function workflowName(w: Pick<Workflow, "id" | "name">): string {
  const known = builtin(w.id);
  return known ? t(`xiumi-projects.wf_name_${known}`) : w.name;
}

export function workflowAbout(w: Pick<Workflow, "id" | "description">): string {
  const known = builtin(w.id);
  return known ? t(`xiumi-projects.wf_about_${known}`) : (w.description ?? "");
}

const STAGES = ["investigate", "implement", "review", "fix", "verify"] as const;

/** A stage's name: a built-in workflow's is translated by its id, and a pipeline from elsewhere has only its kind. */
export function stageName(workflow: string | undefined, stage: { id: string; name?: string; kind: RoleStageKind }): string {
  const known = builtin(workflow) && STAGES.find((s) => s === stage.id);
  return known ? t(`xiumi-projects.wf_stage_${known}`) : stage.name || kindLabel(stage.kind);
}

/** Every workflow a project can have as its default. */
export const choicesOf = (state: ProjectsState): (readonly [string, string])[] => [
  ...BUILTINS.map((name) => [builtinId(name), workflowName({ id: builtinId(name), name })] as const),
  ...state.workflows.map((w) => [w.id, w.name] as const),
];

const CODES = ["workflow_builtin", "workflow_running", "workflow_starting", "workflow_not_found", "no_default_workflow", "task_has_agent", "no_role", "collaboration_roles_off", "roles_unavailable", "todo_not_open"] as const;

export function workflowError(e: unknown): string {
  const code = e instanceof ApiError ? CODES.find((c) => c === e.body.code) : undefined;
  return code ? t(`xiumi-projects.wf_error_${code}`) : projectsError(e);
}

/** What a stage hands on that a later one can be held to: the pipeline returns rejected work to the last stage with it. */
const produces = (s: Pick<WorkflowStage, "contract">): boolean => Boolean(s.contract.commit && !s.contract.verdict);

/** Where stage `i` sends the work when it asks for changes, by the pipeline's own rule. */
export function rejectTo(stages: readonly Pick<WorkflowStage, "contract">[], i: number): number {
  for (let j = i - 1; j >= 0; j--) if (produces(stages[j])) return j;
  return Math.max(i - 1, 0);
}

export const isCheck = (kind: RoleStageKind): boolean => kind === "review" || kind === "verify";

export type StageProblem = "name" | "role" | "role_readonly" | "readonly_commit" | "first_verdict" | "no_commit" | "contract";

/** Why stage `i` could not run as it is; the hub refuses the same ones. */
export function stageProblem(stages: readonly WorkflowStage[], i: number, roles: readonly CollaborationRole[]): StageProblem | undefined {
  const s = stages[i];
  const { commit, artifact, verdict, summary } = s.contract;
  if (!s.name.trim()) return "name";
  if (!s.role) return "role";
  if (commit && !verdict && s.readonly) return "readonly_commit";
  if (!s.readonly && roles.find((r) => r.role === s.role)?.readonly) return "role_readonly";
  if (verdict && i === 0) return "first_verdict";
  if (commit && verdict && !stages.slice(0, i).some(produces)) return "no_commit";
  if (!commit && !artifact && !verdict && !summary) return "contract";
  return undefined;
}

/** A stage of `kind` as it usually is, with the owner's first role for it. */
export function stageOf(kind: RoleStageKind, roles: readonly CollaborationRole[], taken: readonly string[]): WorkflowStage {
  let n = taken.length + 1;
  while (taken.includes(`stage-${n}`)) n++;
  return { id: `stage-${n}`, name: kindLabel(kind), ...kindDefaults(kind, roles) };
}

export function kindDefaults(kind: RoleStageKind, roles: readonly CollaborationRole[], role = ""): Pick<WorkflowStage, "kind" | "role" | "readonly" | "contract"> {
  const fits = (r: CollaborationRole) => kind !== "implement" || !r.readonly;
  const kept = roles.find((r) => r.role === role && r.kind === kind && fits(r));
  const readonly = isCheck(kind) || kind === "investigate";
  const like = [(r: CollaborationRole) => r.kind === kind, (r: CollaborationRole) => isCheck(kind) && isCheck(r.kind), (r: CollaborationRole) => r.readonly === readonly, () => true];
  const best = kept ?? like.map((is) => roles.find((r) => is(r) && fits(r))).find(Boolean);
  return {
    kind,
    role: best?.role ?? role,
    readonly,
    contract: isCheck(kind) ? { commit: true, verdict: true } : kind === "implement" ? { commit: true } : kind === "custom" ? { summary: true } : { artifact: true },
  };
}

export interface Badge {
  text: string;
  /** The owner has something to do. */
  attention: boolean;
}

/** Where a task's pipeline is, in a few words for its card: read off the list's row, so it costs no request. Past its
 *  last stage it waits for the owner only when its workflow asks for that or the supervisor has handed it over. */
export function badgeOf(task: TaskSummary, meta?: TaskMeta): Badge | undefined {
  const p = task.role_pipeline;
  if (!p || task.phase === "done" || task.phase === "cancelled") return undefined;
  const state = p.effective_state ?? p.state;
  switch (state) {
    case "completed":
    case "cancelled":
    case "closed":
      return undefined;
    case "pending_review":
      return task.phase === "pending_review" || meta?.workflow_run?.require_owner_acceptance ? { text: t("xiumi-projects.wf_badge_accept"), attention: true } : { text: t("xiumi-projects.wf_badge_checking"), attention: false };
  }
  const at = { n: Math.min(p.current + 1, p.total), total: p.total };
  if (p.owner_action_required ?? (state === "needs_user" || state === "blocked")) return { text: t("xiumi-projects.wf_badge_blocked", at), attention: true };
  if (state === "ready") return { text: t("xiumi-projects.wf_badge_ready", at), attention: false };
  if (state === "rework") return { text: t("xiumi-projects.wf_badge_rework", at), attention: false };
  const kind = KINDS.find((k) => k === p.stages[p.current]?.kind) ?? "custom";
  return { text: t(`xiumi-projects.wf_badge_${kind}`, at), attention: false };
}

const header = (manager?: string) => (manager ? { [MANAGER_HEADER]: manager } : undefined);
const runPath = (id: string) => `/xiumi/tasks/${encodeURIComponent(id)}/workflow`;
/** A start asks several routes one after the other, and an Agent's computer last. */
const START_TIMEOUT = 125_000;

export interface Read<T> {
  value?: T;
  busy: boolean;
  error?: string;
  refresh: () => void;
}

/** Reads `path` for one manager, again when `version` changes; the last answer stays while a new one is read, but never
 *  another manager's. */
function useRead<T>(path: string, manager: string | undefined, version: unknown): Read<T> & { set: (value: T) => void } {
  const key = `${manager ?? ""} ${path}`;
  const [held, setHeld] = useState<{ key: string; value?: T; busy: boolean; error?: string }>({ key, busy: true });
  const [turn, setTurn] = useState(0);
  const stop = useRef<AbortController>(undefined);
  useEffect(() => {
    const once = new AbortController();
    stop.current = once;
    setHeld((now) => ({ key, value: now.key === key ? now.value : undefined, busy: true }));
    api<T>(path, { headers: header(manager), signal: once.signal }).then(
      (value) => !once.signal.aborted && setHeld({ key, value, busy: false }),
      (e: unknown) => !once.signal.aborted && setHeld((now) => ({ key, value: now.value, busy: false, error: errorText(e) })),
    );
    return () => once.abort();
  }, [key, path, manager, version, turn]);
  const refresh = useCallback(() => setTurn((n) => n + 1), []);
  // An answer to a write is newer than a read still under way.
  const set = useCallback(
    (value: T) => {
      stop.current?.abort();
      setHeld({ key, value, busy: false });
    },
    [key],
  );
  // Until the effect has run, what is held can still be another task's.
  return { value: held.key === key ? held.value : undefined, busy: held.busy, error: held.error, refresh, set };
}

/** The workflows and the roles they name; `version` changes when a workflow was saved here. */
export const useWorkflows = (manager: string | undefined, version: number): Read<WorkflowList> => useRead<WorkflowList>("/xiumi/workflows", manager, version);

export interface StartChoice {
  workflow_id: string;
  machine_id?: string;
  path?: string;
}

export function useWorkflowRun(id: string, manager: string | undefined, version: string): Read<WorkflowRun> & { start: (choice: StartChoice) => Promise<WorkflowRun> } {
  const { set, ...read } = useRead<WorkflowRun>(runPath(id), manager, version);
  const { refresh } = read;
  useEffect(() => {
    const changed = (e: Event) => {
      if ((e as CustomEvent<{ todoId?: string }>).detail?.todoId === id) refresh();
    };
    window.addEventListener(ROLE_PIPELINE_CHANGED_EVENT, changed);
    return () => window.removeEventListener(ROLE_PIPELINE_CHANGED_EVENT, changed);
  }, [id, refresh]);
  const start = async (choice: StartChoice) => {
    const run = await api<WorkflowRun>(`${runPath(id)}/start`, { method: "POST", headers: header(manager), json: choice, timeout: START_TIMEOUT });
    // The start is kept with the task's settings, which its badge reads.
    void readProjects();
    announceRolePipelineChange(id);
    set(run);
    return run;
  };
  return { ...read, start };
}
