import { useState } from "react";
import { t } from "../../i18n";
import { Button, cx, IconButton, Switch } from "../../ui/atoms";
import { Icon } from "../../ui/icons";
import type { WorkflowEdit } from "./api";
import { Field } from "./parts";
import type { WorkflowStage } from "./types";
import { dropTarget } from "./view";
import { CONTRACTS, isCheck, kindDefaults, kindLabel, KINDS, MAX_REWORKS, MAX_STAGES, rejectTo, stageName, stageOf, stageProblem, workflowAbout, workflowError, workflowName, type OfferedWorkflow, type WorkflowList } from "./workflow";

const STAGE_DRAG = "application/x-persona-xiumi-stage";

export type Draft = WorkflowEdit;

/** A workflow as something to change. A built-in one is taken in the reader's language, with roles that exist. */
export const draftOf = (w: OfferedWorkflow): Draft => ({
  name: workflowName(w),
  description: workflowAbout(w),
  stages: w.stages.map(({ runs_as, ...s }) => ({ ...s, name: stageName(w.id, s), role: (w.builtin && runs_as) || s.role })),
  max_rework_rounds: w.max_rework_rounds,
  require_owner_acceptance: w.require_owner_acceptance,
});

function moved<T>(list: readonly T[], from: number, to: number): T[] {
  const out = [...list];
  out.splice(to, 0, ...out.splice(from, 1));
  return out;
}

export function WorkflowEditor({ draft: first, list, onChange, onCancel, onSave }: {
  draft: Draft;
  list: WorkflowList;
  onChange: () => void;
  onCancel: () => void;
  onSave: (draft: Draft) => Promise<void>;
}) {
  const [draft, setDraft] = useState(first);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { stages } = draft;
  const edit = (part: Partial<Draft>) => {
    onChange();
    setError("");
    setDraft((now) => ({ ...now, ...part }));
  };
  const change = (i: number, part: Partial<WorkflowStage>) => edit({ stages: stages.map((s, at) => (at === i ? { ...s, ...part } : s)) });
  const move = (from: number, to: number) => {
    if (from !== to && from >= 0 && to >= 0 && to < stages.length) edit({ stages: moved(stages, from, to) });
  };
  const problems = stages.map((_, i) => stageProblem(stages, i, list.roles));
  const ready = Boolean(draft.name.trim()) && stages.length > 0 && !problems.some(Boolean);
  const submit = () => {
    setBusy(true);
    // The order may have changed since a stage was read, and with it where its "changes" goes.
    const sent = stages.map((s, i) => ({ ...s, on_reject_stage_id: s.contract.verdict ? stages[rejectTo(stages, i)].id : undefined }));
    onSave({ ...draft, stages: sent }).catch((e: unknown) => {
      setError(workflowError(e));
      setBusy(false);
    });
  };

  return (
    <form
      className="xw-editor"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) submit();
      }}
    >
      <div className="xd-body">
        <div className="xd-sections">
          <Field label={t("xiumi-projects.name")}>{(id, className) => <input id={id} className={className} value={draft.name} maxLength={200} onChange={(e) => edit({ name: e.target.value })} />}</Field>
          <Field label={t("xiumi-projects.wf_about")}>{(id, className) => <textarea id={id} className={className} rows={2} maxLength={2000} value={draft.description} onChange={(e) => edit({ description: e.target.value })} />}</Field>
          <section>
            <h3>{t("xiumi-projects.wf_stages")}</h3>
            {stages.length ? (
              <ol className="xw-cards">
                {stages.map((s, i) => (
                  <StageCard
                    key={s.id}
                    stage={s}
                    index={i}
                    stages={stages}
                    list={list}
                    problem={problems[i] && t(`xiumi-projects.wf_problem_${problems[i]}`)}
                    onChange={(part) => change(i, part)}
                    onMove={(to) => move(i, to)}
                    onDropped={(id) => move(stages.findIndex((x) => x.id === id), i)}
                    onRemove={() => edit({ stages: stages.filter((_, at) => at !== i) })}
                  />
                ))}
              </ol>
            ) : (
              <p role="alert" className="xp-error">{t("xiumi-projects.wf_problem_empty")}</p>
            )}
            <div>
              <Button icon="plus" disabled={stages.length >= MAX_STAGES} onClick={() => edit({ stages: [...stages, stageOf(stages.length ? "review" : "implement", list.roles, stages.map((s) => s.id))] })}>{t("xiumi-projects.wf_add_stage")}</Button>
            </div>
          </section>
          <section>
            <h3>{t("xiumi-projects.wf_gate")}</h3>
            <div className="xw-switch">
              <Switch on={draft.require_owner_acceptance} label={t("xiumi-projects.wf_require_owner")} onChange={(on) => edit({ require_owner_acceptance: on })} />
              <div>
                <p>{t("xiumi-projects.wf_require_owner")}</p>
                <p className="xp-muted">{t(draft.require_owner_acceptance ? "xiumi-projects.wf_start_owner" : "xiumi-projects.wf_start_supervisor")}</p>
              </div>
            </div>
            <Field label={t("xiumi-projects.wf_max_rounds")}>
              {(id, className) => (
                <select id={id} className={className} value={draft.max_rework_rounds} onChange={(e) => edit({ max_rework_rounds: Number(e.target.value) })}>
                  {Array.from({ length: MAX_REWORKS + 1 }, (_, n) => <option key={n} value={n}>{n || t("xiumi-projects.wf_no_rounds")}</option>)}
                </select>
              )}
            </Field>
          </section>
        </div>
      </div>
      <footer className="xd-actions">
        {error ? <p role="alert" className="xp-error">{error}</p> : !draft.name.trim() && <p className="xp-muted">{t("xiumi-projects.wf_needs_name")}</p>}
        <span className="xd-gap" />
        <Button onClick={onCancel}>{t("xiumi-projects.cancel")}</Button>
        <Button tone="primary" type="submit" busy={busy} disabled={!ready}>{t("xiumi-projects.save")}</Button>
      </footer>
    </form>
  );
}

function StageCard({ stage, index, stages, list, problem, onChange, onMove, onDropped, onRemove }: {
  stage: WorkflowStage;
  index: number;
  stages: readonly WorkflowStage[];
  list: WorkflowList;
  problem?: string;
  onChange: (part: Partial<WorkflowStage>) => void;
  onMove: (to: number) => void;
  onDropped: (id: string) => void;
  onRemove: () => void;
}) {
  const [over, setOver] = useState(false);
  const { roles } = list;
  const known = roles.find((r) => r.role === stage.role);
  const title = stage.name.trim() || kindLabel(stage.kind);
  const target = rejectTo(stages, index);
  return (
    <li className={cx("xw-card", over && "xp-over")} {...dropTarget([STAGE_DRAG], setOver, (_, id) => onDropped(id))}>
      <div className="xw-line">
        {/* Only the grip starts a drag, so the text in the fields can still be selected. */}
        <span
          className="xw-grip"
          draggable
          title={t("xiumi-projects.wf_drag")}
          onDragStart={(e) => {
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData(STAGE_DRAG, stage.id);
          }}
        >
          <Icon name="grip-vertical" size={14} />
        </span>
        <h4>{index + 1}. {title}</h4>
        <span className="xd-gap" />
        <IconButton icon="arrowUp" size={28} label={t("xiumi-projects.wf_move_up", { stage: title })} disabled={index === 0} onClick={() => onMove(index - 1)} />
        <IconButton icon="arrowDown" size={28} label={t("xiumi-projects.wf_move_down", { stage: title })} disabled={index === stages.length - 1} onClick={() => onMove(index + 1)} />
        <IconButton icon="trash" size={28} label={t("xiumi-projects.wf_remove_stage", { stage: title })} onClick={onRemove} />
      </div>
      <div className="xp-inline">
        <Field label={t("xiumi-projects.wf_stage_name")}>{(id, className) => <input id={id} className={className} value={stage.name} maxLength={80} onChange={(e) => onChange({ name: e.target.value })} />}</Field>
        <Field label={t("xiumi-projects.wf_kind")}>
          {(id, className) => (
            <select id={id} className={className} value={stage.kind} onChange={(e) => {
              const kind = KINDS.find((k) => k === e.target.value) ?? "custom";
              onChange({ ...kindDefaults(kind, roles, stage.role), ...(stage.name === kindLabel(stage.kind) && { name: kindLabel(kind) }) });
            }}>
              {KINDS.map((k) => <option key={k} value={k}>{kindLabel(k)}</option>)}
            </select>
          )}
        </Field>
        <Field label={t("xiumi-projects.wf_role")}>
          {(id, className) => (
            <select id={id} className={className} value={stage.role} onChange={(e) => onChange({ role: e.target.value, ...(roles.find((r) => r.role === e.target.value)?.readonly && stage.kind !== "implement" && { readonly: true }) })}>
              {!known && <option value={stage.role}>{roles.length ? t("xiumi-projects.wf_role_gone", { role: stage.role }) : stage.role}</option>}
              {roles.map((r) => (
                <option key={r.role} value={r.role} disabled={stage.kind === "implement" && r.readonly}>
                  {[r.role, r.name, r.model || r.runtime, r.readonly && t("xiumi-projects.wf_readonly")].filter(Boolean).join(" · ")}
                </option>
              ))}
            </select>
          )}
        </Field>
      </div>
      <div className="xw-checks">
        <label>
          <input type="checkbox" checked={stage.readonly} disabled={stage.kind === "implement" || isCheck(stage.kind)} onChange={(e) => onChange({ readonly: e.target.checked })} />
          {t("xiumi-projects.wf_readonly")}
        </label>
      </div>
      <div className="xw-checks" role="group" aria-label={t("xiumi-projects.wf_contract")}>
        <span>{t("xiumi-projects.wf_contract")}</span>
        {CONTRACTS.map((c) => (
          <label key={c}>
            <input type="checkbox" checked={Boolean(stage.contract[c])} disabled={c === "verdict" && isCheck(stage.kind)} onChange={(e) => onChange({ contract: { ...stage.contract, [c]: e.target.checked } })} />
            {t(`xiumi-projects.wf_contract_${c}`)}
          </label>
        ))}
      </div>
      {stage.contract.verdict && index > 0 && (
        <Field label={t("xiumi-projects.wf_reject_to")}>
          {(id, className) => (
            <>
              <select id={id} className={className} value={stages[target].id} onChange={() => {}}>
                {stages.slice(0, index).map((s, i) => <option key={s.id} value={s.id} disabled={i !== target}>{i + 1}. {s.name || kindLabel(s.kind)}</option>)}
              </select>
              <span className="xp-muted">{t("xiumi-projects.wf_reject_hint")}</span>
            </>
          )}
        </Field>
      )}
      <Field label={t("xiumi-projects.wf_prompt")}>{(id, className) => <textarea id={id} className={className} rows={3} maxLength={2000} value={stage.prompt ?? ""} placeholder={t("xiumi-projects.wf_prompt_hint")} onChange={(e) => onChange({ prompt: e.target.value })} />}</Field>
      {problem && <p role="alert" className="xp-error">{problem}</p>}
    </li>
  );
}
