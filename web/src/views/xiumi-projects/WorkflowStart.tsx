import { useState } from "react";
import { t } from "../../i18n";
import { useStore } from "../../lib/store";
import { Button, toast } from "../../ui/atoms";
import { Field } from "./parts";
import { useView } from "./view";
import { stageName, workflowAbout, workflowError, workflowName, type StartChoice, type WorkflowList } from "./workflow";

/** Picks the workflow a task is started on. A task no Agent is in also says where its first one works. */
export function WorkflowStart({ id, project, list, hasAgent, onStart, onClose }: {
  id: string;
  project?: string;
  list: WorkflowList;
  hasAgent: boolean;
  onStart: (choice: StartChoice) => Promise<void>;
  onClose: () => void;
}) {
  const { state } = useView();
  const machines = useStore((s) => s.machines);
  const home = state.projects.find((p) => p.id === project);
  // The first folder on a computer that is still here; the project can name one that is gone.
  const repo = home?.repos.find((r) => machines.some((m) => m.id === r.machine_id));
  const [chosen, setChosen] = useState(home?.default_workflow_id ?? "");
  const [machine, setMachine] = useState(repo?.machine_id ?? "");
  const [path, setPath] = useState(repo?.path ?? "");
  const [busy, setBusy] = useState(false);
  // A folder is one computer's: another computer gets the project's own there, or none.
  const moveTo = (id: string) => {
    setMachine(id);
    setPath(home?.repos.find((r) => r.machine_id === id)?.path ?? "");
  };
  const workflow = list.workflows.find((w) => w.id === chosen) ?? list.workflows[0];
  if (!workflow) return null;
  const stuck = workflow.stages.some((s) => !s.runs_as);
  const place = hasAgent || !machine ? {} : { machine_id: machine, path: path.trim() };
  return (
    <form
      key={id}
      className="xw-start"
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        onStart({ workflow_id: workflow.id, ...place }).catch((e: unknown) => {
          toast(workflowError(e), "error");
          setBusy(false);
        });
      }}
    >
      <Field label={t("xiumi-projects.workflow_pick")}>
        {(field, className) => (
          <select id={field} className={className} value={workflow.id} onChange={(e) => setChosen(e.target.value)}>
            {list.workflows.map((w) => (
              <option key={w.id} value={w.id}>
                {workflowName(w)}{w.id === home?.default_workflow_id && ` · ${t("xiumi-projects.wf_default")}`}
              </option>
            ))}
          </select>
        )}
      </Field>
      {workflowAbout(workflow) && <p className="xp-muted">{workflowAbout(workflow)}</p>}
      <ol className="xw-chain">
        {workflow.stages.map((s) => (
          <li key={s.id}>
            {stageName(workflow.id, s)} <span className={s.runs_as ? "xp-muted" : "xp-error"}>{s.runs_as ?? t("xiumi-projects.wf_no_role")}</span>
          </li>
        ))}
        {workflow.require_owner_acceptance && <li>{t("xiumi-projects.wf_gate")}</li>}
      </ol>
      {hasAgent ? (
        <p className="xp-muted">{t("xiumi-projects.wf_has_agent")}</p>
      ) : (
        <div className="xp-inline">
          <Field label={t("xiumi-projects.machine")}>
            {(field, className) => (
              <select id={field} className={className} value={machine} onChange={(e) => moveTo(e.target.value)}>
                <option value="">{t("xiumi-projects.wf_no_agent_yet")}</option>
                {machines.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
            )}
          </Field>
          {machine && <Field label={t("xiumi-projects.repo_path")}>{(field, className) => <input id={field} className={className} value={path} placeholder="~/code/app" spellCheck={false} onChange={(e) => setPath(e.target.value)} />}</Field>}
        </div>
      )}
      <p className="xp-muted">{t(workflow.require_owner_acceptance ? "xiumi-projects.wf_start_owner" : "xiumi-projects.wf_start_supervisor")}</p>
      <div className="xp-actions">
        <Button onClick={onClose}>{t("xiumi-projects.cancel")}</Button>
        <Button tone="primary" type="submit" icon="play" busy={busy} disabled={stuck || (!hasAgent && Boolean(machine) && !path.trim())}>{t("xiumi-projects.wf_start")}</Button>
      </div>
    </form>
  );
}
