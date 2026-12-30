// One task opened over the project page, at its own address: what was asked, what ran, what changed, what it cost and how
// it was reviewed. The page behind stays mounted, so its scroll and filters are where they were.
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { TaskSummary } from "../../features/tasks";
import { acceptTask } from "../../features/tasks/api";
import { t } from "../../i18n";
import { errorText } from "../../lib/api";
import { closeGuardMessageKey } from "../../lib/close-guard";
import { navigate } from "../../lib/router";
import { sayStillRunning } from "../../lib/still-running";
import { openAsk, type TodoAsk } from "../../lib/todos";
import { askTake } from "../../lib/todos-ask";
import { Button, IconButton, Loading, toast } from "../../ui/atoms";
import { Empty } from "../../ui/Empty";
import { useEscapeClose, useModalFocus } from "../../ui/overlay";
import { TabPanel, Tabs } from "../../ui/Tabs";
import { useDelivery, type DeliveryTask, type Overview, type Part } from "./delivery";
import { DeliveryOverview } from "./DeliveryOverview";
import { DiffTab } from "./DiffTab";
import { priorityOf } from "./model";
import { PhaseDot, phaseLabel } from "./parts";
import { ReviewsTab } from "./ReviewsTab";
import { RunsTab } from "./RunsTab";
import { UsageTab } from "./UsageTab";
import { useNote } from "./use-note";
import { useView } from "./view";
import { useWorkflowRun } from "./workflow";
import { WorkflowPanel } from "./WorkflowPanel";
import "./delivery.css";

type Tab = "summary" | "runs" | "diff" | "usage" | "reviews";
const PART: Partial<Record<Tab, Part>> = { runs: "runs", diff: "diff", usage: "usage" };

export function TaskDrawer({ id, row, project, manager, onClose, onChanged }: {
  id: string;
  /** The task as the list has it; none while the list is read, or for one it does not hold. */
  row?: TaskSummary;
  /** The project it is in. */
  project?: string;
  manager?: string;
  onClose: () => void;
  onChanged: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const heading = useId();
  const tabs = useId();
  const [tab, setTab] = useState<Tab>("summary");
  const reader = useDelivery(id, manager, row && `${row.phase}:${row.updated_at}`);
  const { base, parts, load, refresh, gone } = reader;
  const workflow = useWorkflowRun(id, manager, row ? `${row.phase}:${row.updated_at}:${row.role_pipeline?.revision ?? ""}` : "");
  const part = PART[tab];
  const wanted = part && !parts[part].value && !parts[part].busy && !parts[part].error;

  useEscapeClose(true, onClose);
  useModalFocus(panel, true);
  useEffect(() => {
    if (wanted) load(part);
  }, [wanted, part, load]);

  const task = base.value?.overview.task;
  const title = task?.title ?? row?.title ?? t("xiumi-projects.delivery_task");
  const phase = task?.phase ?? row?.phase;
  const priority = row ? priorityOf(row) : (task?.priority ?? "normal");
  const reload = () => {
    refresh();
    workflow.refresh();
    if (part) load(part);
  };
  const changed = () => {
    refresh();
    onChanged();
  };
  const note = useNote(id, manager, changed);

  return createPortal(
    <div
      className="xd-backdrop"
      onMouseDown={(e) => {
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        onClose();
      }}
    >
      <div ref={panel} role="dialog" aria-modal="true" aria-labelledby={heading} tabIndex={-1} className="xd-panel">
        <header className="xd-header">
          <div className="xd-title">
            <h2 id={heading}>{title}</h2>
            <p>
              {phase && <span className="xp-phase"><PhaseDot phase={phase} />{phaseLabel(phase)}</span>}
              {priority !== "normal" && <span className={`xp-tag xp-tag-${priority}`}>{t(`xiumi-projects.priority_${priority}`)}</span>}
            </p>
          </div>
          <IconButton icon="retry" label={t("xiumi-projects.delivery_refresh")} onClick={reload} disabled={base.busy} />
          <IconButton icon="external-link" label={t("xiumi-projects.delivery_task_page")} onClick={() => navigate({ name: "tasks", id, manager })} />
          <IconButton icon="x" label={t("ui-atoms.close")} onClick={onClose} />
        </header>
        {gone && !base.value ? (
          <Empty icon="folder" title={t("xiumi-projects.delivery_gone")} action={<Button onClick={onClose}>{t("ui-atoms.close")}</Button>} />
        ) : (
          <>
            <WorkflowPanel key={id} id={id} manager={manager} project={project} read={workflow} onChanged={changed} />
            <Tabs
              idBase={tabs}
              label={title}
              value={tab}
              onChange={setTab}
              className="xd-tabs"
              items={[
                { id: "summary", label: t("xiumi-projects.delivery_tab_summary") },
                { id: "runs", label: t("xiumi-projects.delivery_tab_runs") },
                { id: "diff", label: t("xiumi-projects.delivery_tab_diff") },
                { id: "usage", label: t("xiumi-projects.delivery_tab_usage") },
                { id: "reviews", label: t("xiumi-projects.delivery_tab_reviews") },
              ]}
            />
            {base.error && <Failed text={base.error} onRetry={refresh} />}
            <TabPanel idBase={tabs} id={tab} className="xd-body">
              {!base.value ? (
                !base.error && <Loading />
              ) : tab === "summary" ? (
                <DeliveryOverview overview={base.value.overview} />
              ) : tab === "reviews" ? (
                <ReviewsTab reviews={base.value.reviews} note={note} />
              ) : (
                <>
                  {parts[tab].error && <Failed text={parts[tab].error} onRetry={() => load(tab)} />}
                  {!parts[tab].value && parts[tab].busy && <Loading />}
                  {tab === "runs" && parts.runs.value && <RunsTab key={id} total={parts.runs.value.total} runs={parts.runs.value.items} />}
                  {tab === "diff" && parts.diff.value && <DiffTab id={id} manager={manager} diff={parts.diff.value} />}
                  {tab === "usage" && parts.usage.value && <UsageTab usage={parts.usage.value} />}
                </>
              )}
            </TabPanel>
            {task && <Actions task={task} row={row} manager={manager} session={base.value?.overview.session} accepting={workflow.value?.state === "waiting_owner"} onChanged={changed} />}
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}

function Failed({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <div role="alert" className="xp-notice">
      <span>{text}</span>
      <Button icon="retry" onClick={onRetry}>{t("xiumi-projects.retry")}</Button>
    </div>
  );
}

/** What can be decided here. An ask that only wants a yes is accepted; one with a choice to make is answered on the
 *  task's page. Closing a task whose workflow is at its last stop is accepting it, and says so. The hub alone says whether a task may be closed, and what it holds back is not offered. */
function Actions({ task, row, manager, session, accepting, onChanged }: { task: DeliveryTask; row?: TaskSummary; manager?: string; session?: Overview["session"]; accepting: boolean; onChanged: () => void }) {
  const view = useView();
  const [busy, setBusy] = useState(false);
  const ask = openAsk({ ask: task.ask as TodoAsk | undefined });
  const closed = task.phase === "done" || task.phase === "cancelled";
  const guard = closed ? undefined : task.close_guard;
  // The list's row may be older than what was just read, and a close is decided by the newer.
  const current = row && { ...row, phase: task.phase ?? row.phase, close_guard: task.close_guard as TaskSummary["close_guard"] };

  const accept = (asked: string) => {
    setBusy(true);
    acceptTask(task.id, { asked_at: asked }, manager)
      .then(
        (reply) => {
          const undo = current && (() => view.move({ ...current, phase: "done", close_guard: undefined }, "idle"));
          if (!undo || !sayStillRunning(reply.still_running, task.title, true, undo)) toast(t("xiumi-projects.delivery_accepted"), "ok");
          onChanged();
        },
        (e: unknown) => toast(errorText(e), "error"),
      )
      .finally(() => setBusy(false));
  };

  return (
    <footer className="xd-actions">
      {guard && <p className="xp-muted">{t(closeGuardMessageKey(guard.code))}</p>}
      <span className="xd-gap" />
      {session && <Button icon="external-link" onClick={() => navigate({ name: "session", mid: session.machine_id, sid: session.session_id })}>{t("xiumi-projects.delivery_open_session")}</Button>}
      {view.readOnly ? null : ask && !closed ? (
        askTake(ask) === "accept" ? (
          <Button tone="primary" icon="check" busy={busy} disabled={Boolean(guard)} onClick={() => accept(ask.asked_at)}>{t("xiumi-projects.delivery_accept")}</Button>
        ) : (
          <Button tone="primary" onClick={() => navigate({ name: "tasks", id: task.id, manager })}>{t("xiumi-projects.delivery_answer")}</Button>
        )
      ) : current && task.phase === "done" ? (
        <Button icon="retry" onClick={() => view.move(current, "idle")}>{t("xiumi-projects.reopen")}</Button>
      ) : current && !closed ? (
        <Button tone="primary" icon="check" disabled={Boolean(guard)} onClick={() => view.move(current, "done")}>{t(accepting ? "xiumi-projects.delivery_accept" : "xiumi-projects.mark_done")}</Button>
      ) : null}
    </footer>
  );
}
