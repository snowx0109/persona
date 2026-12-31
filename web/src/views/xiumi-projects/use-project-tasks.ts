// The Core Tasks the project view files and draws: every open and closed task of the assistant on screen, read through
// GET /api/v1/tasks and kept in step with its revision. Nothing about a task is stored here.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { TaskDetailsResponse, TaskSummary } from "../../features/tasks";
import { listTasks, readTaskDetail, readTasksRevision } from "../../features/tasks/api";
import { errorText } from "../../lib/api";
import { onTodoReadsChanged } from "../../lib/todo-read-changes";

/** The most the hub gives in one page. */
const PAGE = 200;
/** Past this many closed tasks the counts say they are partial instead of reading on. */
const MAX_CLOSED_PAGES = 50;
const POLL_MS = 20_000;

export interface ProjectTasks {
  tasks: ReadonlyMap<string, TaskSummary>;
  /** The first open tasks are not in yet. */
  loading: boolean;
  /** Closed tasks are still coming in, so counts may grow. */
  filling: boolean;
  /** There are more closed tasks than are read. */
  partial: boolean;
  error?: string;
  reload: () => void;
  /** Shows a change the hub has confirmed before the next read brings it. */
  patch: (id: string, change: Partial<TaskSummary>) => void;
}

const EMPTY: ReadonlyMap<string, TaskSummary> = new Map();
const isTask = (task: TaskSummary) => task.kind !== "concern";

async function pages(filter: "active" | "closed", manager: string | undefined, signal: AbortSignal, most: number, got: (tasks: TaskSummary[]) => void): Promise<boolean> {
  let cursor: string | undefined;
  for (let n = 0; n < most; n++) {
    const read = await listTasks({ filter, limit: PAGE, manager, signal, ...(cursor && { cursor }) });
    if (read.notModified) return true;
    got(read.data.tasks.filter(isTask));
    const next = read.data.next_cursor;
    if (!next || next === cursor) return true;
    cursor = next;
  }
  return false;
}

export function useProjectTasks(manager: string | undefined): ProjectTasks {
  const [tasks, setTasks] = useState(EMPTY);
  const [loading, setLoading] = useState(true);
  const [filling, setFilling] = useState(true);
  const [partial, setPartial] = useState(false);
  const [error, setError] = useState<string>();
  const [turn, setTurn] = useState(0);

  useEffect(() => {
    const stop = new AbortController();
    const { signal } = stop;
    let etag: string | undefined;
    let settled = false;
    let busy = false;
    let again = false;
    setTasks(EMPTY);
    setLoading(true);
    setFilling(true);
    setPartial(false);
    setError(undefined);

    const readOpen = async () => {
      const open = new Map<string, TaskSummary>();
      await pages("active", manager, signal, Infinity, (page) => page.forEach((task) => open.set(task.id, task)));
      return open;
    };
    const first = async () => {
      const open = await readOpen();
      if (signal.aborted) return;
      setTasks(open);
      setLoading(false);
      const whole = await pages("closed", manager, signal, MAX_CLOSED_PAGES, (page) => {
        if (!signal.aborted) setTasks((held) => new Map([...page.map((task) => [task.id, task] as const), ...held]));
      });
      if (signal.aborted) return;
      setPartial(!whole);
      setFilling(false);
      settled = true;
    };
    // Every open task again and the newest closed ones: an open task in neither was deleted. Older closed tasks do not
    // change on their own, so a busy hub is not asked for its whole history each time.
    const refresh = async () => {
      const open = await readOpen();
      const closed = new Map<string, TaskSummary>();
      await pages("closed", manager, signal, 1, (page) => page.forEach((task) => closed.set(task.id, task)));
      if (signal.aborted) return;
      setTasks((held) => {
        const kept = [...held].filter(([, task]) => task.phase === "done" || task.phase === "cancelled");
        return new Map([...kept, ...closed, ...open]);
      });
    };
    const guarded = async (work: () => Promise<void>) => {
      if (busy) {
        again = true;
        return;
      }
      busy = true;
      try {
        await work();
        if (!signal.aborted) setError(undefined);
      } catch (e) {
        if (!signal.aborted) {
          setError(errorText(e));
          setLoading(false);
          setFilling(false);
        }
      } finally {
        busy = false;
        if (again && !signal.aborted) {
          again = false;
          void guarded(settled ? refresh : first);
        }
      }
    };
    const poll = async () => {
      if (document.visibilityState !== "visible" || busy) return;
      try {
        const seen = await readTasksRevision({ manager, signal, ...(etag && { etag }) });
        const changed = etag !== undefined && !seen.notModified;
        etag = seen.etag ?? etag;
        if (changed || !settled) await guarded(settled ? refresh : first);
      } catch {
        // the next round asks again; a list on screen is worth more than a line about one missed check
      }
    };

    void guarded(first);
    const timer = setInterval(() => void poll(), POLL_MS);
    // "detail" says the task list's revision did not move, so the rows here are current; the list's own reads, which
    // lib/todo-pushes.ts spaces out, set the pace for the rest.
    const off = onTodoReadsChanged((change) => {
      if (change !== "detail") void guarded(settled ? refresh : first);
    });
    return () => {
      stop.abort();
      clearInterval(timer);
      off();
    };
  }, [manager, turn]);

  const patch = useCallback((id: string, change: Partial<TaskSummary>) => {
    setTasks((held) => {
      const task = held.get(id);
      return task ? new Map(held).set(id, { ...task, ...change }) : held;
    });
  }, []);
  const reload = useCallback(() => setTurn((n) => n + 1), []);
  return { tasks, loading, filling, partial, error, reload, patch };
}

/** How many tasks' details one view asks for; the most recently updated ones. */
export const MAX_DETAILS = 200;
const AT_ONCE = 4;

export interface TaskDetails {
  details: ReadonlyMap<string, TaskDetailsResponse>;
  /** Still being read. */
  left: number;
  failed: number;
  /** Older tasks past MAX_DETAILS, not asked for. */
  skipped: number;
}

/**
 * What only a task's own read says: the computer its Agent runs on, what it holds up, its reviews. Read a few at a
 * time and only while a view needs it (`on`), and again when the task changed since.
 */
export function useTaskDetails(tasks: readonly TaskSummary[], on: boolean): TaskDetails {
  const kept = useRef(new Map<string, { version: string; details?: TaskDetailsResponse }>());
  const [, drawn] = useState(0);
  const wanted = useMemo(
    () => (on ? [...tasks].sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1)).slice(0, MAX_DETAILS) : []),
    [tasks, on],
  );
  // a list refresh makes new objects for the same tasks: only another task or a changed one starts a new read
  const key = wanted.map((task) => `${task.manager}/${task.id}@${task.updated_at}`).join("\n");

  useEffect(() => {
    const stop = new AbortController();
    const queue = wanted.filter((task) => kept.current.get(task.id)?.version !== task.updated_at);
    const worker = async () => {
      for (let task = queue.shift(); task && !stop.signal.aborted; task = queue.shift()) {
        let details: TaskDetailsResponse | undefined;
        try {
          details = await readTaskDetail(task.id, { manager: task.manager, signal: stop.signal });
        } catch {
          if (stop.signal.aborted) return;
        }
        if (stop.signal.aborted) return;
        kept.current.set(task.id, { version: task.updated_at, details: details ?? kept.current.get(task.id)?.details });
        drawn((n) => n + 1);
      }
    };
    for (let i = 0; i < AT_ONCE; i++) void worker();
    return () => stop.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the key names every task and version in `wanted`
  }, [key]);

  const details = new Map<string, TaskDetailsResponse>();
  let left = 0;
  let failed = 0;
  for (const task of wanted) {
    const at = kept.current.get(task.id);
    if (at?.details) details.set(task.id, at.details);
    if (at?.version !== task.updated_at) left++;
    else if (!at.details) failed++;
  }
  return { details, left, failed, skipped: on ? tasks.length - wanted.length : 0 };
}
