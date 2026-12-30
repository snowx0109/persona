// The workflow templates, over the page: the built-in ones to copy, the owner's own to change, and which one a project
// starts its tasks on.
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { t } from "../../i18n";
import { Button, IconButton, Loading, toast } from "../../ui/atoms";
import { askConfirm } from "../../ui/confirm";
import { useEscapeClose, useModalFocus } from "../../ui/overlay";
import { createWorkflow, deleteWorkflow, editProject, editWorkflow, projectsError, titleOfProject } from "./api";
import { useView } from "./view";
import { MAX_NAME, stageName, stageOf, useWorkflows, workflowAbout, workflowError, workflowName, type OfferedWorkflow, type WorkflowList } from "./workflow";
import { draftOf, WorkflowEditor, type Draft } from "./WorkflowEditor";
import { missingRoles } from "./WorkflowPanel";
import "./delivery.css";
import "./workflow.css";

/** The name of a copy, cut where the hub would refuse it as too long. */
function copyName(name: string): string {
  const full = (kept: string) => t("xiumi-projects.wf_copy_name", { name: kept });
  const over = [...full(name)].length - MAX_NAME;
  return over > 0 ? full([...name].slice(0, -over).join("")) : full(name);
}

/** A new workflow begins as the usual pair, so it can be saved as it is. */
function blank(list: WorkflowList): Draft {
  const make = stageOf("implement", list.roles, []);
  return { name: "", description: "", stages: [make, stageOf("review", list.roles, [make.id])], max_rework_rounds: 2, require_owner_acceptance: true };
}

export function WorkflowsDrawer({ manager, project, onClose }: { manager?: string; project?: string; onClose: () => void }) {
  const { state, readOnly } = useView();
  const panel = useRef<HTMLDivElement>(null);
  const heading = useId();
  const list = useWorkflows(manager, state.revision);
  const [editing, setEditing] = useState<{ id?: string; draft: Draft }>();
  const changed = useRef(false);
  const home = state.projects.find((p) => p.id === project);

  const leave = async (then: () => void) => {
    if (changed.current && !(await askConfirm({ title: t("xiumi-projects.wf_discard_ask"), message: t("xiumi-projects.wf_discard_hint"), confirmLabel: t("xiumi-projects.wf_discard"), destructive: true }))) return;
    changed.current = false;
    then();
  };
  const back = () => void leave(() => setEditing(undefined));
  useEscapeClose(true, () => (editing ? back() : onClose()));
  useModalFocus(panel, true);
  useEffect(() => {
    if (panel.current) panel.current.querySelector(".xd-body")?.scrollTo?.(0, 0);
  }, [editing]);

  const save = async (draft: Draft) => {
    const id = editing?.id;
    await (id ? editWorkflow(id, draft) : createWorkflow(draft));
    changed.current = false;
    setEditing(undefined);
    toast(t("xiumi-projects.wf_saved"), "ok");
  };
  const remove = async (w: OfferedWorkflow) => {
    if (!(await askConfirm({ title: t("xiumi-projects.wf_delete_ask", { name: w.name }), message: t("xiumi-projects.wf_delete_hint"), confirmLabel: t("xiumi-projects.wf_delete"), destructive: true }))) return;
    await deleteWorkflow(w.id).catch((e: unknown) => toast(workflowError(e), "error"));
  };
  const choose = (id: string) => home && void editProject(home.id, { default_workflow_id: id }).catch((e: unknown) => toast(projectsError(e), "error"));

  const value = list.value;
  const card = (w: OfferedWorkflow) => (
    <li key={w.id} className="xw-card">
      <div className="xw-line">
        <h3>{workflowName(w)}</h3>
        {w.builtin && <span className="xp-tag">{t("xiumi-projects.wf_builtin")}</span>}
        {home?.default_workflow_id === w.id && <span className="xp-tag xw-tag-default">{t("xiumi-projects.wf_default")}</span>}
      </div>
      {workflowAbout(w) && <p className="xp-muted">{workflowAbout(w)}</p>}
      <ol className="xw-chain">
        {w.stages.map((s) => <li key={s.id}>{stageName(w.id, s)} <span className="xp-muted">{s.runs_as ?? s.role}</span></li>)}
        {w.require_owner_acceptance && <li>{t("xiumi-projects.wf_gate")}</li>}
      </ol>
      {!readOnly && value && (
        <div className="xp-actions">
          {home && <Button size="sm" onClick={() => choose(home.default_workflow_id === w.id ? "" : w.id)}>{t(home.default_workflow_id === w.id ? "xiumi-projects.wf_unset_default" : "xiumi-projects.wf_set_default")}</Button>}
          {!w.builtin && <Button size="sm" icon="trash" onClick={() => void remove(w)}>{t("xiumi-projects.wf_delete")}</Button>}
          <Button size="sm" icon="copy" onClick={() => setEditing({ draft: { ...draftOf(w), name: copyName(workflowName(w)) } })}>{t("xiumi-projects.wf_copy")}</Button>
          {!w.builtin && <Button size="sm" icon="write" onClick={() => setEditing({ id: w.id, draft: draftOf(w) })}>{t("xiumi-projects.edit")}</Button>}
        </div>
      )}
    </li>
  );

  return createPortal(
    <div
      className="xd-backdrop"
      onMouseDown={(e) => {
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        void leave(onClose);
      }}
    >
      <div ref={panel} role="dialog" aria-modal="true" aria-labelledby={heading} tabIndex={-1} className="xd-panel xw-drawer">
        <header className="xd-header">
          {editing && <IconButton icon="arrowLeft" label={t("xiumi-projects.back")} onClick={back} />}
          <div className="xd-title">
            <h2 id={heading}>{t(editing ? (editing.id ? "xiumi-projects.wf_edit" : "xiumi-projects.wf_new") : "xiumi-projects.wf_templates")}</h2>
            <p>{home && !editing ? t("xiumi-projects.wf_for_project", { name: titleOfProject(home) }) : t("xiumi-projects.wf_templates_hint")}</p>
          </div>
          <IconButton icon="x" label={t("ui-atoms.close")} onClick={() => void leave(onClose)} />
        </header>
        {editing && value ? (
          <WorkflowEditor key={editing.id ?? "new"} draft={editing.draft} list={value} onChange={() => (changed.current = true)} onCancel={back} onSave={save} />
        ) : (
          <div className="xd-body">
            <div className="xd-sections">
              {list.error && <div role="alert" className="xp-notice"><span>{list.error}</span><Button icon="retry" onClick={list.refresh}>{t("xiumi-projects.retry")}</Button></div>}
              {!value && !list.error && <Loading />}
              {value?.roles_missing && <p className="xd-warn">{missingRoles(value.roles_missing)}</p>}
              {value && (
                <>
                  {!readOnly && <div><Button tone="primary" icon="plus" onClick={() => setEditing({ draft: blank(value) })}>{t("xiumi-projects.wf_new")}</Button></div>}
                  <ul className="xw-cards">{value.workflows.map(card)}</ul>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
