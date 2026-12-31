import { useId, useState, type ReactNode } from "react";
import type { CoreTaskPhase, TaskSummary } from "../../features/tasks";
import { taskPhaseTone } from "../../features/tasks/cache";
import { t } from "../../i18n";
import { Button, cx, Dialog, IconButton, Menu, useMenu, type MenuItem } from "../../ui/atoms";
import { byOrder, NONE, phaseMove, phaseOf, priorityOf, UNREAD, type Row } from "./model";
import { titleOfProject } from "./api";
import { ALL, NO_PROJECT, UNFILED } from "./types";
import type { TaskDetails } from "./use-project-tasks";
import { TASK_DRAG, useView, type View } from "./view";
import { badgeOf } from "./workflow";

export const phaseLabel = (phase: CoreTaskPhase): string => t(`tasks-core.phase_${phase}`);

/** The name of a group's or lane's key. */
export function bucketLabel(view: View, by: "phase" | "priority" | "machine" | "parent" | "project", key: string): string {
  switch (by) {
    case "phase":
      return phaseLabel(key as CoreTaskPhase);
    case "priority":
      return t(`xiumi-projects.priority_${key}`);
    case "machine":
      return key === NONE ? t("xiumi-projects.no_machine") : key === UNREAD ? t("xiumi-projects.machine_unread") : view.machineName(key);
    case "parent":
      return key === NONE ? t("xiumi-projects.no_parent") : (view.tasks.get(key)?.title ?? key);
    case "project": {
      const project = view.state.projects.find((p) => p.id === key);
      return project ? titleOfProject(project) : t("xiumi-projects.unfiled");
    }
  }
}

export function PhaseDot({ phase }: { phase: CoreTaskPhase }) {
  return <span aria-hidden className={cx("xp-dot", `xp-tone-${taskPhaseTone(phase)}`)} />;
}

/** How far the tasks' own details can be trusted, wherever something only they say is shown. */
export function DetailNotes({ read: { left, failed, stale } }: { read: TaskDetails }) {
  const note = (text: string) => <span role="status" className="xp-muted">{text}</span>;
  if (left) return note(t("xiumi-projects.reading_details", { count: left }));
  return (
    <>
      {failed > 0 && note(t("xiumi-projects.details_failed", { count: failed }))}
      {stale > 0 && note(t("xiumi-projects.details_stale", { count: stale }))}
    </>
  );
}

export function ProgressBar({ percent, label }: { percent: number; label: string }) {
  return (
    <span role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="xp-progress">
      <span style={{ width: `${percent}%` }} />
    </span>
  );
}

/** A labelled native choice for the toolbar. */
export function Choice<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: readonly (readonly [T, string])[]; onChange: (v: T) => void }) {
  return (
    <label className="xp-choice">
      <span>{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map(([v, words]) => (
          <option key={v} value={v}>
            {words}
          </option>
        ))}
      </select>
    </label>
  );
}

function taskMenu(view: View, row: Row): MenuItem[] {
  const { task, meta } = row;
  const projects = view.state.projects.filter((p) => !p.archived_at || p.id === row.project).sort(byOrder);
  const items: MenuItem[] = [{ key: "open", label: t("xiumi-projects.open_task"), icon: "external", onSelect: () => view.open(task) }];
  if (view.readOnly) return items;
  const complete = phaseMove(task, "done");
  if (complete === "complete" || complete === "guarded") items.push({ key: "done", label: t("xiumi-projects.mark_done"), icon: "check", onSelect: () => view.move(task, "done") });
  if (phaseMove(task, "idle") === "reopen") items.push({ key: "reopen", label: t("xiumi-projects.reopen"), icon: "undo", onSelect: () => view.move(task, "idle") });
  items.push(
    { key: "dates", label: t("xiumi-projects.edit_dates"), icon: "calendar", onSelect: () => view.editDates(row) },
    {
      key: "file",
      label: t("xiumi-projects.move_to_project"),
      icon: "folder",
      onSelect: () => {},
      children: [
        { key: "auto", label: t("xiumi-projects.file_auto"), detail: t("xiumi-projects.file_auto_hint"), checked: !meta.project_id, onSelect: () => view.file(task.id, "") },
        { key: "none", label: t("xiumi-projects.unfiled"), checked: meta.project_id === NO_PROJECT, onSelect: () => view.file(task.id, NO_PROJECT) },
        ...projects.map((p, i): MenuItem => ({ key: p.id, label: titleOfProject(p), divider: i === 0, checked: meta.project_id === p.id, onSelect: () => view.file(task.id, p.id) })),
      ],
    },
  );
  return items;
}

export function TaskMenu({ row }: { row: Row }) {
  const view = useView();
  const menu = useMenu();
  return (
    <>
      <IconButton icon="more" size={24} label={t("xiumi-projects.task_actions", { title: row.task.title })} onClick={menu.open} aria-haspopup="menu" />
      {menu.anchor && <Menu items={taskMenu(view, row)} anchor={menu.anchor} align="right" onClose={menu.close} />}
    </>
  );
}

/** Where the task's workflow is; nothing for a task without one. */
export function WorkflowBadge({ row }: { row: Row }) {
  const badge = badgeOf(row.task, row.meta);
  return badge && <span className={cx("xp-tag", badge.attention && "xp-tag-high")} title={t("xiumi-projects.workflow")}>{badge.text}</span>;
}

/** The task's title as the way to open it. */
export function TaskTitle({ task, className }: { task: TaskSummary; className?: string }) {
  const view = useView();
  return (
    <button type="button" className={cx("xp-title", className)} title={task.title} onClick={() => view.open(task)}>
      {task.title}
    </button>
  );
}

export function TaskCard({ row, showPhase }: { row: Row; showPhase?: boolean }) {
  const view = useView();
  const { task, meta } = row;
  const priority = priorityOf(task);
  const span = meta.start_date || meta.due_date || task.due_at ? view.span(row) : undefined;
  const late = span && span.end < view.today && phaseOf(task) !== "done" && phaseOf(task) !== "cancelled";
  return (
    <article
      className="xp-card"
      draggable={!view.readOnly}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData(TASK_DRAG, task.id);
      }}
    >
      <div className="xp-card-head">
        <TaskTitle task={task} />
        <TaskMenu row={row} />
      </div>
      <div className="xp-card-meta">
        {showPhase && (
          <span className="xp-phase">
            <PhaseDot phase={phaseOf(task)} />
            {phaseLabel(phaseOf(task))}
          </span>
        )}
        <WorkflowBadge row={row} />
        {priority !== "normal" && <span className={cx("xp-tag", priority === "high" && "xp-tag-high")}>{t(`xiumi-projects.priority_${priority}`)}</span>}
        {row.machine ? <span className="xp-tag">{view.machineName(row.machine)}</span> : row.unread && <span className="xp-tag xp-tag-unread">{t("xiumi-projects.machine_unread")}</span>}
        {span && <span className={cx("xp-dates", late && "xp-late")}>{t("xiumi-projects.date_range", { start: span.start, end: span.end })}</span>}
      </div>
    </article>
  );
}

const field = "min-h-9 w-full min-w-0 rounded-control bg-field px-3 py-2 text-sm text-ink shadow-inset-field outline-none placeholder:text-ink-3 focus:shadow-[inset_0_0_0_1px_var(--accent)]";

export function Field({ label, children }: { label: string; children: (id: string, className: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="xp-field">
      <label htmlFor={id}>{label}</label>
      {children(id, field)}
    </div>
  );
}

/** Sets or clears the two dates of a task without the chart. */
export function DatesDialog({ row, onClose, onSave }: { row: Row; onClose: () => void; onSave: (start: string, due: string) => void }) {
  const [start, setStart] = useState(row.meta.start_date ?? "");
  const [due, setDue] = useState(row.meta.due_date ?? "");
  const backwards = Boolean(start && due && due < start);
  return (
    <Dialog
      open
      onClose={onClose}
      title={t("xiumi-projects.edit_dates")}
      footer={
        <>
          <Button onClick={onClose}>{t("xiumi-projects.cancel")}</Button>
          <Button tone="primary" disabled={backwards} onClick={() => onSave(start, due)}>
            {t("xiumi-projects.save")}
          </Button>
        </>
      }
    >
      <div className="xp-form">
        <p className="xp-muted">{row.task.title}</p>
        <Field label={t("xiumi-projects.start_date")}>{(id, className) => <input id={id} type="date" className={className} value={start} onChange={(e) => setStart(e.target.value)} />}</Field>
        <Field label={t("xiumi-projects.due_date")}>{(id, className) => <input id={id} type="date" className={className} value={due} onChange={(e) => setDue(e.target.value)} />}</Field>
        {backwards ? <p role="alert" className="xp-error">{t("xiumi-projects.dates_backwards")}</p> : <p className="xp-muted">{t("xiumi-projects.dates_hint")}</p>}
      </div>
    </Dialog>
  );
}

/** Where a page address points when it names no project. */
export const placeTitle = (place: string): string => (place === UNFILED ? t("xiumi-projects.unfiled") : place === ALL ? t("xiumi-projects.all_tasks") : t("xiumi-projects.nav"));
