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
/** The wait after a failed list read. It doubles with each failure in a row, up to the second number. */
const RETRY_MS = [5_000, 60_000] as const;

export interface ProjectTasks {
  tasks: ReadonlyMap<string, TaskSummary>;
  /** The first open tasks are not in yet. */
  loading: boolean;
  /** Closed tasks are still coming in, so counts may grow. */
  filling: boolean;
  /** There are more closed tasks than are read. */
  partial: boolean;
  error?: string;
  /** The last read failed, so `tasks` are the ones from before it and may be out of date. It is tried again by itself. */
  stale: boolean;
  /** Reads the list now, whatever its revision says and however long the next try would wait. */
  reload: () => void;
  /** Shows a change the hub has confirmed before the next read brings it. */
  patch: (id: string, change: Partial<TaskSummary>) => void;
}

const EMPTY: ReadonlyMap<string, TaskSummary> = new Map();
const isTask = (task: TaskSummary) => task.kind !== "concern";
const isClosed = (task: TaskSummary) => task.phase === "done" || task.phase === "cancelled";
const backoff = ([least, most]: readonly [number, number], failures: number) => Math.min(least * 2 ** (failures - 1), most);

/** Who wants the list looked at. Only "reload" reads it without asking first whether its revision moved. */
type Ask = "poll" | "push" | "reload";

/** Reads up to `most` pages. `revision` is the first page's: every later page was read after it. */
async function pages(filter: "active" | "closed", manager: string | undefined, signal: AbortSignal, most: number, got: (tasks: TaskSummary[]) => void): Promise<{ whole: boolean; revision?: string }> {
  let cursor: string | undefined;
  let revision: string | undefined;
  for (let n = 0; n < most; n++) {
    const read = await listTasks({ filter, limit: PAGE, manager, signal, ...(cursor && { cursor }) });
    if (n === 0) revision = read.revision;
    if (read.notModified) return { whole: true, revision };
    got(read.data.tasks.filter(isTask));
    const next = read.data.next_cursor;
    if (!next || next === cursor) return { whole: true, revision };
    cursor = next;
  }
  return { whole: false, revision };
}

export function useProjectTasks(manager: string | undefined): ProjectTasks {
  const [tasks, setTasks] = useState(EMPTY);
  const [loading, setLoading] = useState(true);
  const [filling, setFilling] = useState(true);
  const [partial, setPartial] = useState(false);
  const [error, setError] = useState<string>();
  const [stale, setStale] = useState(false);
  const [turn, setTurn] = useState(0);
  const askAgain = useRef(() => {});

  useEffect(() => {
    const stop = new AbortController();
    const { signal } = stop;
    /** The list revision the rows here cover. It moves only once a list was read and applied, so a change whose read
     *  failed still counts as one. */
    let applied: string | undefined;
    let opened = false;
    let settled = false;
    let busy = false;
    let next: Ask | undefined;
    let failures = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    setTasks(EMPTY);
    setLoading(true);
    setFilling(true);
    setPartial(false);
    setError(undefined);
    setStale(false);

    const readOpen = async () => {
      const open = new Map<string, TaskSummary>();
      const { revision } = await pages("active", manager, signal, Infinity, (page) => page.forEach((task) => open.set(task.id, task)));
      return { open, revision };
    };
    // Both answer with the revision of the first page they asked for: whatever changed after it is not surely in the rest.
    const first = async () => {
      const { open, revision } = await readOpen();
      if (signal.aborted) return;
      // the closed ones are there when an earlier try failed half way
      setTasks((held) => new Map([...[...held].filter(([, task]) => isClosed(task)), ...open]));
      setLoading(false);
      opened = true;
      const { whole } = await pages("closed", manager, signal, MAX_CLOSED_PAGES, (page) => {
        if (!signal.aborted) setTasks((held) => new Map([...held, ...page.filter((task) => !open.has(task.id)).map((task) => [task.id, task] as const)]));
      });
      if (signal.aborted) return;
      setPartial(!whole);
      setFilling(false);
      settled = true;
      return revision;
    };
    // Every open task again and the newest closed ones: an open task in neither was deleted. Older closed tasks do not
    // change on their own, so a busy hub is not asked for its whole history each time.
    const refresh = async () => {
      const { open, revision } = await readOpen();
      const closed = new Map<string, TaskSummary>();
      await pages("closed", manager, signal, 1, (page) => page.forEach((task) => closed.set(task.id, task)));
      if (signal.aborted) return;
      setTasks((held) => new Map([...[...held].filter(([, task]) => isClosed(task)), ...closed, ...open]));
      return revision;
    };
    const bringUpToDate = async (ask: Ask) => {
      let seen: string | undefined;
      if (settled && ask !== "reload") {
        try {
          const answer = await readTasksRevision({ manager, signal, ...(applied && { etag: applied }) });
          seen = answer.revision ?? answer.etag;
          if (applied && (answer.notModified || seen === applied)) return;
        } catch {
          // Not every hub can tell its revision. A push still says that something changed; a poll alone says nothing, and
          // a list on screen is worth more than a line about one missed check.
          if (ask === "poll" && !failures) return;
        }
      }
      const revision = await (settled ? refresh : first)();
      // `seen` was read before the list, so the list covers it too
      applied = revision ?? seen;
    };
    const sync = async (ask: Ask): Promise<void> => {
      if (busy) {
        // what is being read may be from before this change
        if (ask !== "poll" && next !== "reload") next = ask;
        return;
      }
      if (ask === "reload") {
        clearTimeout(retry);
        retry = undefined;
        failures = 0;
      }
      if (retry !== undefined) return; // it looks at every change since
      busy = true;
      try {
        await bringUpToDate(ask);
        if (signal.aborted) return;
        failures = 0;
        setError(undefined);
        setStale(false);
      } catch (e) {
        if (signal.aborted) return;
        failures++;
        setError(errorText(e));
        setStale(opened);
        setLoading(false);
        setFilling(false);
        retry = setTimeout(() => {
          retry = undefined;
          poll();
        }, backoff(RETRY_MS, failures));
      } finally {
        busy = false;
        const waiting = next;
        next = undefined;
        if (waiting && !signal.aborted) void sync(waiting);
      }
    };
    const poll = () => {
      if (document.visibilityState === "visible") void sync("poll");
    };

    void sync("push");
    const timer = setInterval(poll, POLL_MS);
    // "detail" says the task list's revision did not move, so the rows here are current. The list's own reads, which
    // lib/todo-pushes.ts spaces out, set the pace for the rest, but they also follow changes outside the Core Tasks.
    const off = onTodoReadsChanged((change) => {
      if (change === "reset") setTurn((n) => n + 1); // another login: neither the rows nor their revision are its own
      else if (change !== "detail") void sync("push");
    });
    askAgain.current = () => {
      setError(undefined);
      if (!opened) setLoading(true);
      void sync("reload");
    };
    return () => {
      stop.abort();
      clearInterval(timer);
      clearTimeout(retry);
      off();
    };
  }, [manager, turn]);

  const patch = useCallback((id: string, change: Partial<TaskSummary>) => {
    setTasks((held) => {
      const task = held.get(id);
      return task ? new Map(held).set(id, { ...task, ...change }) : held;
    });
  }, []);
  const reload = useCallback(() => askAgain.current(), []);
  return { tasks, loading, filling, partial, error, stale, reload, patch };
}

/** How many tasks' details one view asks for; the most recently updated ones. */
export const MAX_DETAILS = 200;
const AT_ONCE = 4;
/** As RETRY_MS, for one task's details. */
const DETAIL_RETRY_MS = [10_000, 120_000] as const;

interface KeptDetails {
  details?: TaskDetailsResponse;
  /** The `updated_at` the details were read for. */
  version?: string;
  /** The last read, when it failed: the `updated_at` it was for, how many failed in a row, and when to try again. */
  failed?: { version: string; times: number; until: number };
}

export interface TaskDetails {
  details: ReadonlyMap<string, TaskDetailsResponse>;
  /** Still being read. */
  left: number;
  /** Their read failed and there is nothing older to show. */
  failed: number;
  /** Their read failed, so `details` has what was read before the task changed. */
  stale: number;
  /** Older tasks past MAX_DETAILS, not asked for. */
  skipped: number;
}

/**
 * What only a task's own read says: the computer its Agent runs on, what it holds up, its reviews. Read a few at a
 * time and only while a view needs it (`on`), again when the task changed since, and after a wait when it failed.
 */
export function useTaskDetails(tasks: readonly TaskSummary[], on: boolean): TaskDetails {
  const kept = useRef(new Map<string, KeptDetails>());
  const [, drawn] = useState(0);
  const [round, setRound] = useState(0);
  const wanted = useMemo(
    () => (on ? [...tasks].sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1)).slice(0, MAX_DETAILS) : []),
    [tasks, on],
  );
  // a list refresh makes new objects for the same tasks: only another task or a changed one starts a new read
  const key = wanted.map((task) => `${task.manager}/${task.id}@${task.updated_at}`).join("\n");

  useEffect(() => {
    const stop = new AbortController();
    let retry: ReturnType<typeof setTimeout> | undefined;
    const failedOf = (task: TaskSummary) => {
      const failed = kept.current.get(task.id)?.failed;
      return failed?.version === task.updated_at ? failed : undefined;
    };
    const queue = wanted.filter((task) => kept.current.get(task.id)?.version !== task.updated_at && (failedOf(task)?.until ?? 0) <= Date.now());
    const worker = async () => {
      for (let task = queue.shift(); task && !stop.signal.aborted; task = queue.shift()) {
        const version = task.updated_at;
        let read: KeptDetails;
        try {
          read = { details: await readTaskDetail(task.id, { manager: task.manager, signal: stop.signal }), version };
        } catch {
          const times = (failedOf(task)?.times ?? 0) + 1;
          read = { ...kept.current.get(task.id), failed: { version, times, until: Date.now() + backoff(DETAIL_RETRY_MS, times) } };
        }
        if (stop.signal.aborted) return;
        kept.current.set(task.id, read);
        drawn((n) => n + 1);
      }
    };
    const tryAgain = () => {
      if (document.visibilityState === "visible") setRound((n) => n + 1);
      else retry = setTimeout(tryAgain, DETAIL_RETRY_MS[0]);
    };
    void Promise.all(Array.from({ length: AT_ONCE }, worker)).then(() => {
      const due = Math.min(...wanted.map((task) => failedOf(task)?.until ?? Infinity));
      if (!stop.signal.aborted && due < Infinity) retry = setTimeout(tryAgain, Math.max(due - Date.now(), 0));
    });
    return () => {
      stop.abort();
      clearTimeout(retry);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the key names every task and version in `wanted`
  }, [key, round]);

  const details = new Map<string, TaskDetailsResponse>();
  let left = 0;
  let failed = 0;
  let stale = 0;
  for (const task of wanted) {
    const at = kept.current.get(task.id);
    if (at?.details) details.set(task.id, at.details);
    if (at?.version === task.updated_at) continue;
    if (at?.failed?.version !== task.updated_at) left++;
    else if (at.details) stale++;
    else failed++;
  }
  return { details, left, failed, stale, skipped: on ? tasks.length - wanted.length : 0 };
}
