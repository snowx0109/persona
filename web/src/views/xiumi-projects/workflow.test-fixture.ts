// The built-in workflows and runs as the hub answers them (server/internal/xiumiprojects/workflow_http.go, workflow_run.go).
import type { CollaborationRole } from "../../lib/role-pipeline";
import type { OfferedWorkflow, RunStage, WorkflowList, WorkflowRun } from "./workflow";

export const role = (slug: string, kind: CollaborationRole["kind"], over: Partial<CollaborationRole> = {}): CollaborationRole => ({
  role: slug, name: slug.slice(1), purpose: "", kind, capability: kind, default_kind: kind, runtime: "claude", model: `model-${slug.slice(1)}`,
  readonly: kind === "review" || kind === "investigate", worktree: false, default_contract: {}, ...over,
});

export const ROLES = [role("@dev", "implement"), role("@codeinsight", "investigate"), role("@review", "review", { runtime: "codex" })];

const implement = { id: "implement", name: "Implement", kind: "implement", role: "@dev", readonly: false, contract: { commit: true }, prompt: "Build it.", runs_as: "@dev" } as const;
const review = { id: "review", name: "Read-only review", kind: "review", role: "@review", readonly: true, contract: { commit: true, verdict: true }, on_reject_stage_id: "implement", prompt: "Check it.", runs_as: "@review" } as const;
const investigate = { id: "investigate", name: "Settle the approach", kind: "investigate", role: "@core", readonly: true, contract: { artifact: true }, prompt: "Look.", runs_as: "@codeinsight" } as const;

export const OFFERED: OfferedWorkflow[] = [
  { id: "wf_builtin_standard", name: "Implement and review", stages: [implement, review], max_rework_rounds: 2, require_owner_acceptance: true, builtin: true },
  { id: "wf_builtin_strict", name: "Investigate, implement and review", stages: [investigate, implement, review], max_rework_rounds: 2, require_owner_acceptance: true, builtin: true },
  { id: "wf_builtin_quick", name: "Quick fix", stages: [{ ...implement, id: "fix" }, { ...review, id: "verify", kind: "verify", on_reject_stage_id: "fix" }], max_rework_rounds: 1, require_owner_acceptance: false, builtin: true },
];

export const offered = (over: Partial<WorkflowList> = {}): WorkflowList => ({ workflows: OFFERED, roles: ROLES, ...over });

export const notStarted = (over: Partial<WorkflowRun> = {}): WorkflowRun => ({ task_id: "a", state: "not_started", rounds: 0, max_rounds: 0, stages: [], actions: ["start"], recover: [], available: offered(), ...over });

export const runStage = (id: "implement" | "review", state: RunStage["state"], over: Partial<RunStage> = {}): RunStage => {
  const { runs_as: _, prompt: __, on_reject_stage_id: ___, ...stage } = { on_reject_stage_id: "", ...(id === "review" ? review : implement) };
  return { ...stage, state, ...over };
};

export const running = (over: Partial<WorkflowRun> = {}): WorkflowRun => ({
  task_id: "a", state: "running", workflow: { id: "wf_builtin_standard", name: "Implement and review", builtin: true }, revision: 7, rounds: 0, max_rounds: 2,
  stages: [runStage("implement", "running", { current: true, session: { machine_id: "mac", session_id: "s1" } }), runStage("review", "pending")],
  gate: { state: "pending" }, next: { to: "stage", stage: "review" }, actions: ["cancel"], recover: [], has_agent: true, ...over,
});
