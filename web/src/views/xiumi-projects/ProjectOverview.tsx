import { useMemo, useState } from "react";
import { t } from "../../i18n";
import { useStore } from "../../lib/store";
import { Button, IconButton, toast } from "../../ui/atoms";
import { askConfirm } from "../../ui/confirm";
import { navigate } from "../../lib/router";
import { deleteProject, editProject, projectsError, type ProjectChange } from "./api";
import { progressOf, type Row } from "./model";
import { DetailNotes, Field, phaseLabel, ProgressBar } from "./parts";
import { ALL, type Project } from "./types";
import type { TaskDetails } from "./use-project-tasks";
import { useView } from "./view";
import { choicesOf } from "./workflow";

const SHOWN = ["working", "waiting", "needs_you", "pending_review", "idle"] as const;

/** Says whether it was saved, so a form keeps what was typed when it was not. */
type Save = (edit: ProjectChange) => Promise<boolean>;

export function ProjectOverview({ project, rows, read }: { project: Project; rows: readonly Row[]; read: TaskDetails }) {
  const { state, readOnly, tasks, machineName, openWorkflows } = useView();
  const progress = progressOf(rows.map((r) => r.task));
  const [editing, setEditing] = useState(false);
  const save: Save = (edit) =>
    editProject(project.id, edit).then(
      () => true,
      (e: unknown) => {
        toast(projectsError(e), "error");
        return false;
      },
    );
  const remove = async () => {
    const yes = await askConfirm({ title: t("xiumi-projects.delete_project_ask", { name: project.name }), message: t("xiumi-projects.delete_project_hint"), confirmLabel: t("xiumi-projects.delete_project"), destructive: true });
    if (!yes) return;
    await deleteProject(project.id).then(
      () => navigate({ name: "xiumi-projects", id: ALL }),
      (e: unknown) => toast(projectsError(e), "error"),
    );
  };
  // the computers the project is set up on, then the ones its Agents were seen on
  const machines = [...new Set([...project.repos.map((r) => r.machine_id), ...rows.flatMap((r) => r.machine ?? [])])];

  return (
    <div className="xp-scroll">
      <div className="xp-overview">
        <section className="xp-block" aria-label={t("xiumi-projects.about")}>
          {editing ? (
            <About project={project} onCancel={() => setEditing(false)} onSave={(edit) => void save(edit).then((ok) => ok && setEditing(false))} />
          ) : (
            <>
              <div className="xp-block-head">
                <h2 className="xp-project-name">
                  {project.icon && <span aria-hidden>{project.icon}</span>}
                  <span>{project.name}</span>
                </h2>
                {!readOnly && <Button icon="write" onClick={() => setEditing(true)}>{t("xiumi-projects.edit")}</Button>}
              </div>
              {project.description ? (
                <details open className="xp-goal">
                  <summary>{t("xiumi-projects.goal")}</summary>
                  <p>{project.description}</p>
                </details>
              ) : (
                <p className="xp-muted">{t("xiumi-projects.no_goal")}</p>
              )}
            </>
          )}
        </section>

        <section className="xp-block" aria-label={t("xiumi-projects.progress")}>
          <div className="xp-block-head">
            <h2>{t("xiumi-projects.progress")}</h2>
            <strong className="xp-percent">{t("xiumi-projects.percent", { percent: progress.percent })}</strong>
          </div>
          <ProgressBar percent={progress.percent} label={t("xiumi-projects.progress_of", { name: project.name })} />
          <p className="xp-muted">{t("xiumi-projects.progress_line", { done: progress.done, total: progress.total - progress.cancelled, cancelled: progress.cancelled })}</p>
          <dl className="xp-stats">
            {SHOWN.map((phase) => (
              <div key={phase}>
                <dt>{phaseLabel(phase)}</dt>
                <dd>{progress.phases[phase]}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section className="xp-block" aria-label={t("xiumi-projects.places")}>
          <h2>{t("xiumi-projects.places")}</h2>
          <DetailNotes read={read} />
          {machines.length ? (
            <ul className="xp-list">
              {machines.map((mid) => {
                const repos = project.repos.filter((r) => r.machine_id === mid);
                return (
                  <li key={mid}>
                    <span className="xp-machine">{machineName(mid)}</span>
                    {repos.map((r) => (
                      <span key={r.path} className="xp-repo">
                        <code>{r.path}</code>
                        {!readOnly && <IconButton icon="x" size={24} label={t("xiumi-projects.remove_repo", { path: r.path })} onClick={() => void save((now) => ({ repos: now.repos.filter((x) => x.machine_id !== r.machine_id || x.path !== r.path) }))} />}
                      </span>
                    ))}
                    {!repos.length && <span className="xp-muted">{t("xiumi-projects.seen_running")}</span>}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="xp-muted">{t("xiumi-projects.no_places")}</p>
          )}
          {!readOnly && <AddRepo onAdd={(repo) => save((now) => ({ repos: [...now.repos, repo] }))} />}
        </section>

        <section className="xp-block" aria-label={t("xiumi-projects.sources")}>
          <h2>{t("xiumi-projects.sources")}</h2>
          <p className="xp-muted">{t("xiumi-projects.sources_hint")}</p>
          <Sources project={project} readOnly={readOnly} save={save} titleOf={(id) => tasks.get(id)?.title ?? id} />
        </section>

        <section className="xp-block" aria-label={t("xiumi-projects.workflow")}>
          <div className="xp-block-head">
            <h2>{t("xiumi-projects.workflow")}</h2>
            <Button icon="workflow" onClick={() => openWorkflows(project.id)}>{t("xiumi-projects.wf_templates")}</Button>
          </div>
          <p className="xp-muted">{t("xiumi-projects.workflow_hint")}</p>
          <Field label={t("xiumi-projects.wf_default_label")}>
            {(id, className) => (
              <select id={id} className={className} disabled={readOnly} value={project.default_workflow_id ?? ""} onChange={(e) => void save({ default_workflow_id: e.target.value })}>
                <option value="">{t("xiumi-projects.none")}</option>
                {choicesOf(state).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
              </select>
            )}
          </Field>
        </section>

        {!readOnly && (
          <div className="xp-danger">
            <Button icon="archive" onClick={() => void save({ archived: !project.archived_at })}>{t(project.archived_at ? "xiumi-projects.restore" : "xiumi-projects.archive")}</Button>
            <Button tone="danger" icon="trash" onClick={() => void remove()}>{t("xiumi-projects.delete_project")}</Button>
          </div>
        )}
      </div>
    </div>
  );
}

function About({ project, onCancel, onSave }: { project: Project; onCancel: () => void; onSave: (edit: ProjectChange) => void }) {
  const [name, setName] = useState(project.name);
  const [icon, setIcon] = useState(project.icon ?? "");
  const [description, setDescription] = useState(project.description ?? "");
  return (
    <form
      className="xp-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) onSave({ name, icon, description });
      }}
    >
      <Field label={t("xiumi-projects.name")}>{(id, className) => <input id={id} className={className} value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />}</Field>
      <Field label={t("xiumi-projects.icon")}>{(id, className) => <input id={id} className={className} value={icon} maxLength={16} placeholder="📁" onChange={(e) => setIcon(e.target.value)} />}</Field>
      <Field label={t("xiumi-projects.goal")}>{(id, className) => <textarea id={id} className={className} rows={6} value={description} onChange={(e) => setDescription(e.target.value)} />}</Field>
      <div className="xp-actions">
        <Button onClick={onCancel}>{t("xiumi-projects.cancel")}</Button>
        <Button tone="primary" type="submit" disabled={!name.trim()}>{t("xiumi-projects.save")}</Button>
      </div>
    </form>
  );
}

function AddRepo({ onAdd }: { onAdd: (repo: { machine_id: string; path: string }) => Promise<boolean> }) {
  const machines = useStore((s) => s.machines);
  const [machine, setMachine] = useState("");
  const [path, setPath] = useState("");
  const chosen = machines.some((m) => m.id === machine) ? machine : (machines[0]?.id ?? "");
  if (!machines.length) return null;
  return (
    <form
      className="xp-inline"
      onSubmit={(e) => {
        e.preventDefault();
        if (path.trim()) void onAdd({ machine_id: chosen, path: path.trim() }).then((ok) => ok && setPath(""));
      }}
    >
      <Field label={t("xiumi-projects.machine")}>
        {(id, className) => (
          <select id={id} className={className} value={chosen} onChange={(e) => setMachine(e.target.value)}>
            {machines.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label={t("xiumi-projects.repo_path")}>{(id, className) => <input id={id} className={className} value={path} placeholder="~/code/app" spellCheck={false} onChange={(e) => setPath(e.target.value)} />}</Field>
      <Button type="submit" icon="plus" disabled={!path.trim()}>{t("xiumi-projects.add")}</Button>
    </form>
  );
}

/** What files tasks here by themselves: a direction, and the tasks whose subtasks belong to the project. */
function Sources({ project, readOnly, save, titleOf }: { project: Project; readOnly: boolean; save: Save; titleOf: (id: string) => string }) {
  const { tasks } = useView();
  const directions = useMemo(() => {
    const names = new Map<string, string>();
    for (const task of tasks.values()) if (task.effective_direction_id) names.set(task.effective_direction_id, task.effective_direction_name?.trim() || task.effective_direction_id);
    if (project.direction_id && !names.has(project.direction_id)) names.set(project.direction_id, project.direction_id);
    return [...names].sort((a, b) => a[1].localeCompare(b[1]));
  }, [tasks, project.direction_id]);
  // a task that already has subtasks is what one would pick; any other can still be moved here by hand
  const parents = useMemo(() => {
    const ids = new Set<string>();
    for (const task of tasks.values()) if (task.part_of && tasks.has(task.part_of)) ids.add(task.part_of);
    return [...ids].filter((id) => !project.root_todo_ids.includes(id)).sort((a, b) => titleOf(a).localeCompare(titleOf(b)));
  }, [tasks, project.root_todo_ids, titleOf]);
  return (
    <div className="xp-form">
      <Field label={t("xiumi-projects.direction")}>
        {(id, className) => (
          <select id={id} className={className} disabled={readOnly} value={project.direction_id ?? ""} onChange={(e) => void save({ direction_id: e.target.value })}>
            <option value="">{t("xiumi-projects.no_direction")}</option>
            {directions.map(([key, name]) => (
              <option key={key} value={key}>
                {name}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label={t("xiumi-projects.root_tasks")}>
        {(id, className) => (
          <>
            {project.root_todo_ids.length > 0 && (
              <ul className="xp-list">
                {project.root_todo_ids.map((root) => (
                  <li key={root} className="xp-repo">
                    <span>{titleOf(root)}</span>
                    {!readOnly && <IconButton icon="x" size={24} label={t("xiumi-projects.remove_root", { title: titleOf(root) })} onClick={() => void save((now) => ({ root_todo_ids: now.root_todo_ids.filter((x) => x !== root) }))} />}
                  </li>
                ))}
              </ul>
            )}
            <select id={id} className={className} disabled={readOnly || !parents.length} value="" onChange={(e) => {
                const root = e.target.value;
                if (root) void save((now) => ({ root_todo_ids: [...now.root_todo_ids.filter((x) => x !== root), root] }));
              }}>
              <option value="">{t("xiumi-projects.add_root")}</option>
              {parents.map((key) => (
                <option key={key} value={key}>
                  {titleOf(key)}
                </option>
              ))}
            </select>
          </>
        )}
      </Field>
    </div>
  );
}
