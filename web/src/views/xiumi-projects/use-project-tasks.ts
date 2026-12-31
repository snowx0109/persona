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
  /** Reads every task again now, whatever the list's revision says and however long the next try would wait. */
  reload: () => void;
  /** The same for a change made here, which needs no more than the open tasks and the newest closed ones. */
  refresh: () => void;
  /** Shows a change the hub has confirmed before the next read brings it. */
  patch: (id: string, change: Partial<TaskSummary>) => void;
}

const EMPTY: ReadonlyMap<string, TaskSummary> = new Map();
const isTask = (task: TaskSummary) => task.kind !== "concern";
const backoff = ([least, most]: readonly [number, number], failures: number) => Math.min(least * 2 ** (failures - 1), most);

/** Who wants the list looked at, the most pressing last. The last two read it without asking first whether its revision
 *  moved, and only "reload" reads every closed task whatever the hub counts. */
const ASKS = ["poll", "push", "refresh", "reload"] as const;
type Ask = (typeof ASKS)[number];

interface Pages {
  rows: Map<string, TaskSummary>;
  whole: boolean;
  /** The first page's: every later page was read after it. */
  revision?: string;
  /** How many closed tasks the hub counted for the first page. */
  closed: number;
}

/** Reads up to `most` pages, handing each on as it comes. */
async function pages(filter: "active" | "closed", manager: string | undefined, signal: AbortSignal, most: number, got?: (tasks: TaskSummary[]) => void): Promise<Pages> {
  const out: Pages = { rows: new Map(), whole: false, closed: 0 };
  let cursor: string | undefined;
  for (let n = 0; n < most; n++) {
    const read = await listTasks({ filter, limit: PAGE, manager, signal, ...(cursor && { cursor }) });
    if (n === 0) out.revision = read.revision;
    if (read.notModified) return { ...out, whole: true };
    if (n === 0) out.closed = read.data.counts.closed;
    const tasks = read.data.tasks.filter(isTask);
    for (const task of tasks) out.rows.set(task.id, task);
    got?.(tasks);
    const next = read.data.next_cursor;
    if (!next || next === cursor) return { ...out, whole: true };
    cursor = next;
  }
  return out;
}

export function useProjectTasks(manager: string | undefined): ProjectTasks {
  const [tasks, setTasks] = useState(EMPTY);
  const [loading, setLoading] = useState(true);
  const [filling, setFilling] = useState(true);
  const [partial, setPartial] = useState(false);
  const [error, setError] = useState<string>();
  const [stale, setStale] = useState(false);
  const [turn, setTurn] = useState(0);
  const askAgain = useRef((_ask: Ask) => {});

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

    /** The closed tasks as last read, and how many more the hub counted than are here. */
    let closed: ReadonlyMap<string, TaskSummary> = EMPTY;
    let beyond = 0;
    const readOpen = () => pages("active", manager, signal, Infinity);
    /** Adds what came in. Nothing leaves before a read is complete, so one that fails half way loses no row. */
    const add = (rows: Iterable<[string, TaskSummary]>) => {
      if (!signal.aborted) setTasks((held) => new Map([...held, ...rows]));
    };
    // The three below answer with the revision of the first page asked for: whatever changed after it is not surely in
    // the rest. A complete read replaces what was here, so a task in neither half was deleted.
    const readClosed = async ({ rows: open, revision }: Pages) => {
      const read = await pages("closed", manager, signal, MAX_CLOSED_PAGES, (page) => add(page.filter((task) => !open.has(task.id)).map((task) => [task.id, task])));
      if (signal.aborted) return;
      closed = read.rows;
      beyond = read.closed - closed.size;
      setTasks(new Map([...closed, ...open]));
      setPartial(!read.whole);
      setFilling(false);
      settled = true;
      return revision;
    };
    const readAll = async () => {
      const open = await readOpen();
      if (signal.aborted) return;
      add(open.rows);
      setLoading(false);
      opened = true;
      return readClosed(open);
    };
    // Every open task again and the newest closed ones. Older closed tasks change only by being deleted, which the hub's
    // count of them tells, so a busy hub is not asked for its whole history each time.
    const readChanges = async () => {
      const open = await readOpen();
      const newest = await pages("closed", manager, signal, 1);
      if (signal.aborted) return;
      const next = newest.whole ? newest.rows : new Map([...[...closed].filter(([id]) => !open.rows.has(id)), ...newest.rows]);
      if (!newest.whole && newest.closed - next.size !== beyond) return readClosed(open);
      closed = next;
      beyond = newest.closed - next.size;
      setTasks(new Map([...closed, ...open.rows]));
      return open.revision;
    };
    const bringUpToDate = async (ask: Ask) => {
      let seen: string | undefined;
      if (settled && (ask === "poll" || ask === "push")) {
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
      const revision = await (settled && ask !== "reload" ? readChanges : readAll)();
      // `seen` was read before the list, so the list covers it too
      applied = revision ?? seen;
    };
    const sync = async (ask: Ask): Promise<void> => {
      if (busy) {
        // what is being read may be from before this change
        if (ask !== "poll" && ASKS.indexOf(ask) > ASKS.indexOf(next ?? "poll")) next = ask;
        return;
      }
      if (ask === "refresh" || ask === "reload") {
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
    askAgain.current = (ask) => {
      setError(undefined);
      if (!opened) setLoading(true);
      void sync(ask);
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
  const reload = useCallback(() => askAgain.current("reload"), []);
  const refresh = useCallback(() => askAgain.current("refresh"), []);
  return { tasks, loading, filling, partial, error, stale, reload, refresh, patch };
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
