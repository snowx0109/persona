// The workflow a task runs on, at the top of its drawer: every stage with its state, what follows the current one, and
// what can be done about it. A task without one is started on a workflow here.
import { useId, useState } from "react";
import { t } from "../../i18n";
import { cancelRolePipeline, announceRolePipelineChange, dispatchRoleAgent, newRolePipelineKey, recoverRolePipeline, resumeRolePipeline, shortHead, type RolePipelineRecoveryKind } from "../../lib/role-pipeline";
import { navigate } from "../../lib/router";
import { Button, cx, toast } from "../../ui/atoms";
import { askConfirm } from "../../ui/confirm";
import { Icon } from "../../ui/icons";
import { useView } from "./view";
import { reasonText } from "./words";
import { kindLabel, stageName, workflowError, workflowName, type Read, type RunStage, type StageState, type StartChoice, type WorkflowRun } from "./workflow";
import { WorkflowStart } from "./WorkflowStart";
import "./workflow.css";

const ICON: Record<StageState | "closed", string> = { pending: "clock", running: "play", passed: "check", rejected: "undo", waiting_owner: "warning", cancelled: "x", closed: "archive" };
const GATE = "gate";

export function WorkflowPanel({ id, manager, project, read, onChanged }: {
  id: string;
  manager?: string;
  /** The project the task is shown in: its default workflow and folder are offered first. */
  project?: string;
  read: Read<WorkflowRun> & { start: (choice: StartChoice) => Promise<WorkflowRun> };
  onChanged: () => void;
}) {
  const { readOnly } = useView();
  const run = read.value;
  const [starting, setStarting] = useState(false);
  const [chosen, setChosen] = useState<string>();
  const details = useId();
  if (!run) {
    return read.error ? (
      <section className="xw-panel" aria-label={t("xiumi-projects.workflow")}>
        <p className="xw-line"><span className="xp-muted">{t("xiumi-projects.wf_unread")}</span><Button size="sm" icon="retry" onClick={read.refresh}>{t("xiumi-projects.retry")}</Button></p>
      </section>
    ) : null;
  }
  const workflow = run.workflow;
  const nameOf = (stage: { id: string; name?: string; kind: RunStage["kind"] }) => stageName(workflow?.id, stage);
  const named = (stage: string | undefined) => {
    const found = run.stages.find((s) => s.id === stage);
    return found ? nameOf(found) : "";
  };
  const open = run.stages.find((s) => s.id === chosen);
  const canStart = !readOnly && run.actions.includes("start");
  const start = async (choice: StartChoice) => {
    const made = await read.start(choice);
    setStarting(false);
    if (made.agent_error) toast(t("xiumi-projects.wf_agent_failed", { reason: reasonText(made.agent_error) }), "error");
    else toast(t("xiumi-projects.wf_started"), "ok");
    onChanged();
  };

  return (
    <section className="xw-panel" aria-label={t("xiumi-projects.workflow")}>
      <div className="xw-line">
        <h3>{workflow ? workflowName(workflow) : t(run.stages.length ? "xiumi-projects.wf_elsewhere" : "xiumi-projects.workflow")}</h3>
        <span role="status" className={cx("xp-tag", (run.state === "blocked" || run.state === "waiting_owner" || (run.state === "waiting_agent" && run.reason !== "starting")) && "xp-tag-high")}>{t(`xiumi-projects.wf_run_${run.state}`)}</span>
        {run.rounds > 0 && <span className="xp-muted">{t("xiumi-projects.wf_rounds", { n: run.rounds, max: run.max_rounds })}</span>}
        <span className="xd-gap" />
        {canStart && !starting && <Button size="sm" tone={run.stages.length ? "secondary" : "primary"} icon="play" onClick={() => setStarting(true)}>{t(run.stages.length ? "xiumi-projects.wf_start_again" : "xiumi-projects.wf_start")}</Button>}
        {!readOnly && <RunActions id={id} manager={manager} run={run} onDone={() => { read.refresh(); onChanged(); }} />}
      </div>

      {run.stages.length > 0 && (
        <ol className="xw-steps">
          {run.stages.map((stage, i) => (
            <li key={stage.id} data-state={stage.state} aria-current={stage.current ? "step" : undefined}>
              <button type="button" aria-expanded={chosen === stage.id} aria-controls={chosen === stage.id ? details : undefined} onClick={() => setChosen(chosen === stage.id ? undefined : stage.id)}>
                <span className="xw-mark" aria-hidden><Icon name={ICON[stage.state]} size={12} /></span>
                <span className="xw-step-words">
                  <b>{i + 1}. {nameOf(stage)}</b>
                  <span>{t(`xiumi-projects.wf_stage_state_${stage.state}`)}{Boolean(stage.reworks) && ` · ${t("xiumi-projects.wf_reworked", { n: stage.reworks ?? 0 })}`}</span>
                </span>
              </button>
            </li>
          ))}
          {run.gate && (
            <li key={GATE} data-state={run.gate.state} aria-current={run.gate.state === "waiting_owner" ? "step" : undefined}>
              <span className="xw-step">
                <span className="xw-mark" aria-hidden><Icon name={ICON[run.gate.state]} size={12} /></span>
                <span className="xw-step-words">
                  <b>{t("xiumi-projects.wf_gate")}</b>
                  <span>{gateText(run.gate)}</span>
                </span>
              </span>
            </li>
          )}
        </ol>
      )}
      {open && <StageDetails id={details} stage={open} />}
      <RunWords run={run} named={named} />
      {starting && canStart && run.available && <WorkflowStart id={id} project={project} list={run.available} hasAgent={Boolean(run.has_agent)} onStart={start} onClose={() => setStarting(false)} />}
    </section>
  );
}

const gateText = (gate: NonNullable<WorkflowRun["gate"]>): string =>
  gate.state === "closed" ? t(gate.by_supervisor ? "xiumi-projects.wf_gate_supervisor" : "xiumi-projects.wf_gate_unasked") : t(`xiumi-projects.wf_stage_state_${gate.state}`);

/** What is happening and what follows, in one or two sentences. */
function RunWords({ run, named }: { run: WorkflowRun; named: (stage?: string) => string }) {
  const lines: string[] = [];
  switch (run.state) {
    case "unavailable":
      lines.push(run.reason === "off" ? t("xiumi-projects.wf_off") : t("xiumi-projects.wf_unavailable", { reason: reasonText(run.reason) }));
      break;
    case "not_started":
      lines.push(run.available?.roles_missing ? missingRoles(run.available.roles_missing) : t("xiumi-projects.wf_none"));
      break;
    case "waiting_agent":
      lines.push(run.reason === "starting" ? t("xiumi-projects.wf_agent_starting") : run.reason === "start_failed" ? t("xiumi-projects.wf_agent_failed", { reason: run.detail ?? "" }) : t("xiumi-projects.wf_needs_agent"));
      break;
    case "waiting_owner":
      lines.push(t(run.reason === "early_check" ? "xiumi-projects.wf_accept_early" : run.gate?.checking ? "xiumi-projects.wf_accept_checking" : "xiumi-projects.wf_accept_now"));
      break;
    case "reviewing":
      lines.push(t("xiumi-projects.wf_supervisor_closes"));
      break;
    case "blocked":
      lines.push(run.reason === "rounds_used_up" ? t("xiumi-projects.wf_rounds_used_up") : run.reason === "question" ? t("xiumi-projects.wf_question") : run.detail || t("xiumi-projects.wf_blocked"));
      break;
    case "paused":
      lines.push(run.detail || t("xiumi-projects.wf_paused"));
      break;
    case "running":
      if (run.reason && run.detail) lines.push(run.detail);
  }
  const { next } = run;
  if (next && (run.state === "running" || run.state === "waiting_agent" || run.state === "paused")) {
    lines.push(next.to === "stage" ? t("xiumi-projects.wf_next_stage", { stage: named(next.stage) }) : t(next.to === "owner" ? "xiumi-projects.wf_next_owner" : "xiumi-projects.wf_next_finish"));
    if (next.reject_to) lines.push(next.reject_to === "stage" ? t("xiumi-projects.wf_next_reject", { stage: named(next.reject_stage) }) : t("xiumi-projects.wf_next_reject_owner"));
  }
  return lines.length ? <p className="xw-words">{lines.join(" ")}</p> : null;
}

export const missingRoles = (why: string): string => (why === "off" ? t("xiumi-projects.wf_off") : t("xiumi-projects.wf_roles_unread", { reason: reasonText(why) }));

function StageDetails({ id, stage }: { id: string; stage: RunStage }) {
  const head = shortHead(stage.head);
  const { session } = stage;
  return (
    <div id={id} className="xw-details">
      <div className="xw-facts">
        <span>{kindLabel(stage.kind)}</span>
        <span>{stage.role}{stage.readonly && ` · ${t("xiumi-projects.wf_readonly")}`}</span>
        {stage.agent && <span>{[stage.agent, stage.model].filter(Boolean).join(" · ")}</span>}
        {Boolean(stage.reworks) && <span>{t("xiumi-projects.wf_reworked", { n: stage.reworks ?? 0 })}</span>}
        {Boolean(stage.rejections) && <span>{t("xiumi-projects.wf_rejected", { n: stage.rejections ?? 0 })}</span>}
        {(stage.verdict === "pass" || stage.verdict === "changes") && <span>{t(`xiumi-projects.wf_verdict_${stage.verdict}`)}</span>}
        {head && <code>{head}</code>}
        {stage.artifact && <code>{stage.artifact}</code>}
      </div>
      {stage.summary && <p>{stage.summary}</p>}
      {Boolean(stage.findings?.length) && <ul>{stage.findings?.map((f, i) => <li key={i}>{f}</li>)}</ul>}
      {session ? (
        <div><Button size="sm" icon="external-link" onClick={() => navigate({ name: "session", mid: session.machine_id, sid: session.session_id })}>{t("xiumi-projects.delivery_open_session")}</Button></div>
      ) : (
        <p className="xp-muted">{t("xiumi-projects.wf_no_session")}</p>
      )}
    </div>
  );
}

function RunActions({ id, manager, run, onDone }: { id: string; manager?: string; run: WorkflowRun; onDone: () => void }) {
  const [busy, setBusy] = useState("");
  const act = (name: string, send: () => Promise<unknown>) => {
    setBusy(name);
    send()
      .then(
        () => {
          toast(t("role-pipeline.recovery_done"), "ok");
          announceRolePipelineChange(id);
        },
        (e: unknown) => toast(workflowError(e), "error"),
      )
      .finally(() => {
        setBusy("");
        // After a refusal too: it says the page showed an older state.
        onDone();
      });
  };
  const cancel = async () => {
    if (await askConfirm({ title: t("xiumi-projects.wf_cancel_ask"), message: t("xiumi-projects.wf_cancel_hint"), confirmLabel: t("xiumi-projects.wf_cancel"), destructive: true }))
      act("cancel", () => cancelRolePipeline(id, manager, { expectedRevision: run.revision, idempotencyKey: newRolePipelineKey() }));
  };
  const recover = (kind: RolePipelineRecoveryKind) => act(kind, () => recoverRolePipeline(id, manager, kind, { expectedRevision: run.revision, idempotencyKey: newRolePipelineKey() }));
  const resume = run.actions.includes("resume");
  // Resuming starts the stage again, which is what these two would do; archiving is what cancelling is for here.
  const others = run.recover.filter((kind) => kind !== "archive" && !(resume && (kind === "retry_stage" || kind === "unblock")));
  return (
    <>
      {resume && <Button size="sm" tone="primary" icon="play" busy={busy === "resume"} disabled={Boolean(busy)} onClick={() => act("resume", () => resumeRolePipeline(id, manager))}>{t("xiumi-projects.wf_resume")}</Button>}
      {run.actions.includes("dispatch") && <Button size="sm" tone="primary" icon="play" busy={busy === "dispatch"} disabled={Boolean(busy)} onClick={() => act("dispatch", () => dispatchRoleAgent(id, manager, run.revision ?? 0))}>{t("xiumi-projects.wf_dispatch")}</Button>}
      {others.map((kind) => <Button key={kind} size="sm" busy={busy === kind} disabled={Boolean(busy)} onClick={() => recover(kind)}>{t(`role-pipeline.recovery_${kind}`)}</Button>)}
      {run.actions.includes("cancel") && <Button size="sm" busy={busy === "cancel"} disabled={Boolean(busy)} onClick={() => void cancel()}>{t("xiumi-projects.wf_cancel")}</Button>}
    </>
  );
}
