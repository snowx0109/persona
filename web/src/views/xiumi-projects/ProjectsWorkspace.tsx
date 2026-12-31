// Projects: the assistant's Core Tasks filed into folders and projects. Tasks are read and changed through the Core
// Task routes only; which project a task is in, its planned dates and the page's own arrangement are kept by
// /api/v1/xiumi/projects.
import { useCallback, useId, useMemo, useState } from "react";
import type { CoreTaskPhase, TaskSummary } from "../../features/tasks";
import { editTask } from "../../features/tasks/api";
import { applyTaskWrittenToCache } from "../../features/tasks/cache";
import { t } from "../../i18n";
import { errorText } from "../../lib/api";
import { closeGuardMessageKey } from "../../lib/close-guard";
import { sessionKey } from "../../lib/child-sessions";
import { useChosenManager, useShownManager } from "../../lib/manager-choice";
import { multiManager, useRoster } from "../../lib/managers";
import { navigate } from "../../lib/router";
import { sayStillRunning } from "../../lib/still-running";
import { useStore } from "../../lib/store";
import { NARROW, useMedia } from "../../lib/viewport";
import { Button, IconButton, PageLoading, toast, useNow } from "../../ui/atoms";
import { Empty } from "../../ui/Empty";
import { TabPanel, Tabs } from "../../ui/Tabs";
import { openTask, useOpenTask } from "./address";
import { editTaskMeta, titleOfProject, projectsError, readProjects, useProjects } from "./api";
import { inPlace, phaseMove, progressOf, projectResolver, type Row } from "./model";
import { DatesDialog, placeTitle } from "./parts";
import { ProjectActivity } from "./ProjectActivity";
import { ProjectIssues } from "./ProjectIssues";
import { ProjectOverview } from "./ProjectOverview";
import { ProjectTree } from "./ProjectTree";
import { dayOf, spanOf } from "./schedule";
import { TaskDrawer } from "./TaskDrawer";
import { ALL, UNFILED, type TaskMeta } from "./types";
import { useProjectTasks, useTaskDetails } from "./use-project-tasks";
import { ViewContext, type View } from "./view";
import { WorkflowsDrawer } from "./WorkflowsDrawer";
import "./xiumi-projects.css";

type Tab = "overview" | "issues" | "activity";
const NO_META: TaskMeta = {};

/** Reads the task's Agent: the one still linked, the latest first. */
const agentOf = (agents: readonly { machine_id: string; session_id: string; linked_at: string; dismissed_at?: string | null }[] | undefined) =>
  [...(agents ?? [])].filter((a) => !a.dismissed_at).sort((a, b) => (a.linked_at < b.linked_at ? 1 : -1))[0];

export function ProjectsWorkspace({ id, onToggleSidebar }: { id?: string; onToggleSidebar?: () => void }) {
  const { state, error } = useProjects();
  const roster = useRoster();
  const chosen = useChosenManager();
  const shown = useShownManager();
  const manager = multiManager(roster) ? shown : (chosen ?? undefined);
  const read = useProjectTasks(manager);
  const { tasks, patch, reload } = read;
  const readOnly = useStore((s) => s.readOnlySession);
  const machines = useStore((s) => s.machines);
  const sessions = useStore((s) => s.sessions);
  const narrow = useMedia(NARROW);
  const today = dayOf(useNow(60_000)) ?? "";
  const tabs = useId();
  const [tab, setTab] = useState<Tab>("issues");
  const [dating, setDating] = useState<Row | null>(null);
  const [workflows, setWorkflows] = useState<{ project?: string } | null>(null);

  const place = id ?? ALL;
  const opened = useOpenTask();
  const project = state?.projects.find((p) => p.id === place);
  const virtual = place === ALL || place === UNFILED;
  const shownTab: Tab = virtual && tab === "overview" ? "issues" : tab;

  const filed = useMemo(() => {
    if (!state) return [];
    const resolve = projectResolver(state, tasks);
    return [...tasks.values()].map((task): Row => ({ task, project: resolve(task), meta: state.task_meta[task.id] ?? NO_META }));
  }, [state, tasks]);
  const counts = useMemo(() => {
    const by = new Map<string, TaskSummary[]>(state?.projects.map((p) => [p.id, []]));
    const unfiled: TaskSummary[] = [];
    for (const row of filed) (row.project ? by.get(row.project) : unfiled)?.push(row.task);
    return {
      progress: new Map([...by].map(([key, list]) => [key, progressOf(list)] as const)),
      all: progressOf(filed.map((r) => r.task)),
      unfiled: progressOf(unfiled),
    };
  }, [state, filed]);
  const here = useMemo(() => filed.filter((r) => inPlace(place, r.project)), [filed, place]);
  const hereTasks = useMemo(() => here.map((r) => r.task), [here]);
  // the board shows nothing only a task's own read knows, so it alone costs no extra reads
  const layout = state?.view_prefs.layout ?? "board";
  const detailed = Boolean(state) && shownTab !== "activity" && (shownTab === "overview" || layout !== "board");
  const read1 = useTaskDetails(hereTasks, detailed);
  const { details } = read1;

  const models = useMemo(() => {
    const out = new Map<string, string>();
    for (const [mid, list] of Object.entries(sessions)) for (const s of list) if (s.model) out.set(sessionKey(mid, s.session_id), s.model);
    return out;
  }, [sessions]);
  // `details` is a new map after each read; how many are in, awaited and out of date tells the rows apart
  const rows = useMemo(
    () =>
      here.map((row): Row => {
        const found = details.get(row.task.id)?.task;
        const agent = agentOf(found?.agents);
        const machine = agent?.machine_id ?? found?.planned_run?.machine_id;
        const model = (agent && models.get(sessionKey(agent.machine_id, agent.session_id))) ?? found?.planned_run?.model;
        return machine || model ? { ...row, machine, model } : detailed && !found ? { ...row, unread: true } : row;
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- see above
    [here, details.size, read1.left, read1.stale, detailed, models],
  );

  const machineName = useCallback((mid: string) => machines.find((m) => m.id === mid)?.name ?? mid, [machines]);

  if (!state) {
    return (
      <Frame title={t("xiumi-projects.nav")} onToggleSidebar={onToggleSidebar}>
        {error ? <Empty icon="warning" title={t("xiumi-projects.load_failed")} detail={error} action={<Button icon="retry" onClick={() => void readProjects()}>{t("xiumi-projects.retry")}</Button>} /> : <PageLoading />}
      </Frame>
    );
  }

  const move = (task: TaskSummary, to: CoreTaskPhase) => {
    if (readOnly) return;
    switch (phaseMove(task, to)) {
      case "none":
        return;
      case "guarded":
        toast(t(closeGuardMessageKey(task.close_guard?.code ?? "")), "error");
        return;
      case "derived":
        toast(t("xiumi-projects.phase_derived"), "error");
        return;
      case "complete":
      case "reopen":
    }
    const done = to === "done";
    const save = (value: boolean) =>
      editTask(task.id, { done: value }, task.manager).then((reply) => {
        applyTaskWrittenToCache(reply.task);
        patch(task.id, { phase: value ? "done" : "idle", done_at: reply.task.done_at, updated_at: reply.task.updated_at, close_guard: undefined });
        return reply;
      });
    const failed = (e: unknown) => toast(errorText(e), "error");
    void save(done).then((reply) => {
      if (!done || !sayStillRunning(reply.still_running, task.title, false, () => void save(false).catch(failed))) toast(t(done ? "tasks-core.marked_done" : "tasks-core.reopened"), "ok");
    }, failed);
  };
  const saveMeta = (task: string, edit: TaskMeta) => {
    if (!readOnly) void editTaskMeta(task, edit).catch((e: unknown) => toast(projectsError(e), "error"));
  };
  const view: View = {
    state,
    prefs: state.view_prefs,
    tasks,
    details,
    today,
    readOnly,
    machineName,
    span: (row) => spanOf(row, today),
    open: (task) => openTask(place, task.id),
    move,
    file: (task, to) => saveMeta(task, { project_id: to }),
    schedule: saveMeta,
    editDates: setDating,
    openWorkflows: (id) => setWorkflows({ project: id }),
  };
  const open = (to: string) => navigate({ name: "xiumi-projects", id: to });
  const tree = <ProjectTree place={place} counts={counts} onOpen={open} />;
  const title = narrow && !id ? t("xiumi-projects.nav") : project ? titleOfProject(project) : placeTitle(place);

  let content: React.ReactNode;
  if (narrow && !id) content = tree;
  else if (!project && !virtual) content = <Empty icon="folder" title={t("xiumi-projects.gone")} action={<Button onClick={() => open(ALL)}>{t("xiumi-projects.all_tasks")}</Button>} />;
  else {
    content = (
      <div className="xp-main">
        <Tabs
          idBase={tabs}
          label={title}
          value={shownTab}
          onChange={setTab}
          className="xp-tabs"
          items={[
            ...(virtual ? [] : [{ id: "overview" as const, label: t("xiumi-projects.tab_overview") }]),
            { id: "issues" as const, label: t("xiumi-projects.tab_issues"), count: here.length },
            { id: "activity" as const, label: t("xiumi-projects.tab_activity") },
          ]}
        />
        {(read.error || read.stale) && (
          <div role="alert" className="xp-notice">
            <span>{[read.stale && t("xiumi-projects.stale"), read.error].filter(Boolean).join(" ")}</span>
            {read.error && <Button icon="retry" onClick={reload}>{t("xiumi-projects.retry")}</Button>}
          </div>
        )}
        {(read.filling || read.partial) && !read.loading && !read.error && <p role="status" className="xp-notice">{t(read.filling ? "xiumi-projects.filling" : "xiumi-projects.partial")}</p>}
        <TabPanel idBase={tabs} id={shownTab} className="xp-panel">
          {read.loading ? (
            <PageLoading />
          ) : shownTab === "overview" && project ? (
            <ProjectOverview key={project.id} project={project} rows={rows} />
          ) : shownTab === "activity" ? (
            <ProjectActivity key={place} rows={here} />
          ) : (
            <ProjectIssues key={place} place={place} rows={rows} reading={read1.left} failed={read1.failed} stale={read1.stale} skipped={read1.skipped} />
          )}
        </TabPanel>
      </div>
    );
  }

  return (
    <ViewContext value={view}>
      <Frame
        title={title}
        onToggleSidebar={onToggleSidebar}
        onBack={narrow && id ? () => navigate({ name: "xiumi-projects" }) : undefined}
        action={<IconButton icon="workflow" label={t("xiumi-projects.wf_templates")} onClick={() => view.openWorkflows(project?.id)} />}
      >
        {error && <div role="alert" className="xp-notice"><span>{error}</span><Button icon="retry" onClick={() => void readProjects()}>{t("xiumi-projects.retry")}</Button></div>}
        <div className="xp-body">
          {!narrow && <aside className="xp-side">{tree}</aside>}
          {content}
        </div>
      </Frame>
      {opened && (
        <TaskDrawer
          key={opened}
          id={opened}
          row={tasks.get(opened)}
          project={filed.find((r) => r.task.id === opened)?.project}
          manager={manager}
          onClose={() => navigate({ name: "xiumi-projects", id: place }, true)}
          onChanged={reload}
        />
      )}
      {workflows && <WorkflowsDrawer manager={manager} project={workflows.project} onClose={() => setWorkflows(null)} />}
      {dating && (
        <DatesDialog
          row={dating}
          onClose={() => setDating(null)}
          onSave={(start, due) => {
            saveMeta(dating.task.id, { start_date: start, due_date: due });
            setDating(null);
          }}
        />
      )}
    </ViewContext>
  );
}

function Frame({ title, onToggleSidebar, onBack, action, children }: { title: string; onToggleSidebar?: () => void; onBack?: () => void; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="flex h-full min-w-0 flex-col bg-page">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line bg-surface px-3 sm:px-4">
        {onToggleSidebar && <IconButton icon="sidebar" label={t("app.sidebar")} onClick={onToggleSidebar} className="lg:hidden" />}
        {onBack && <IconButton icon="arrowLeft" label={t("xiumi-projects.back")} onClick={onBack} />}
        <h1 className="min-w-0 flex-1 truncate text-base font-semibold text-ink">{title}</h1>
        {action}
      </header>
      {children}
    </section>
  );
}
