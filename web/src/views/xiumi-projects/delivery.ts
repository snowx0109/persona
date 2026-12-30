// One task's delivery as the hub composes it (GET /api/v1/xiumi/tasks/{id}/delivery): the overview and reviews come with
// every answer, the rest is read when its tab is first shown.
import { useCallback, useEffect, useRef, useState } from "react";
import type { Item } from "../../lib/types";
import { ApiError, api, errorText, sessionPath } from "../../lib/api";
import { MANAGER_HEADER } from "../../lib/manager-choice";
import type { CoreTaskPhase, TaskSummary } from "../../features/tasks";
import type { TodoAsk } from "../../lib/todos";

export type Part = "runs" | "usage" | "diff";

export interface PullRequest {
  url: string;
  title?: string;
  state?: string;
  draft?: boolean;
  checks?: string;
  review?: string;
}

export interface Criterion {
  criterion: string;
  state: string;
  evidence?: string;
  at?: string;
  artifacts?: { kind?: string; url?: string; label?: string }[];
}

export interface DeliveryTask {
  id: string;
  title: string;
  phase?: CoreTaskPhase;
  priority?: TaskSummary["priority"];
  created_at?: string;
  updated_at?: string;
  due_at?: string;
  done_at?: string | null;
  close_guard?: { code: string };
  ask?: TodoAsk | null;
  brief?: { goal?: string; out_of_bounds?: string[] } | null;
  delivery?: { state: string } | null;
  pr_url?: string;
  pr_status?: PullRequest | null;
  other_prs?: PullRequest[];
  start_error?: string;
}

export interface Overview {
  task: DeliveryTask;
  description: string;
  criteria: Criterion[];
  /** Open tasks that wait for this one. */
  blocks?: { id: string; title: string }[] | null;
  /** The session that last worked on it. */
  session?: { machine_id: string; session_id: string };
}

export interface ReviewEvent {
  at?: string;
  kind: "lifecycle" | "review" | "auto_review" | "finding" | "decision" | "ask" | "check" | "report" | "answer" | "note";
  by?: string;
  verdict?: string;
  round?: number;
  title?: string;
  text?: string;
  detail?: string;
  checks?: { criterion: string; met: boolean; evidence?: string }[];
  count?: number;
  blocking?: number;
  machine_id?: string;
  session_id?: string;
  replaced?: boolean;
}

export interface Reviews {
  state?: string;
  round: number;
  partial?: boolean;
  events: ReviewEvent[];
}

export interface Run {
  n: number;
  machine_id: string;
  session_id: string;
  agent?: string;
  title?: string;
  role: "work" | "review";
  source?: string;
  model?: string;
  effort?: string;
  state?: string;
  reason?: string;
  archived?: boolean;
  running?: boolean;
  linked_at?: string;
  started_at?: string;
  ended_at?: string;
  duration_seconds?: number;
  branch?: string;
  cwd?: string;
  start_error?: string;
}

export interface Tokens {
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
  total: number;
}

export interface ModelUsage {
  model: string;
  fast?: boolean;
  tokens: Tokens;
  cost_usd: number | null;
}

export interface Usage {
  partial: boolean;
  sessions_total: number;
  sessions_counted: number;
  /** null: nothing was counted, which is not zero. */
  tokens: Tokens | null;
  cost_usd: number | null;
  cost_partial: boolean;
  runs: {
    n: number;
    role: "work" | "review";
    machine_id: string;
    session_id: string;
    state: "counted" | "partial" | "missing";
    reason?: string;
    running?: boolean;
    tokens: Tokens | null;
    cost_usd: number | null;
    cost_partial: boolean;
    models: ModelUsage[];
  }[];
  models: ModelUsage[];
}

export interface Hunk {
  header?: string;
  old_start: number;
  new_start: number;
  lines: string[] | null;
}

export interface FileDiff {
  path: string;
  old_path?: string;
  status?: string;
  added: number;
  deleted: number;
  binary?: boolean;
  generated?: boolean;
  withheld?: boolean;
  deferred?: boolean;
  truncated?: boolean;
  hunks?: Hunk[];
}

export interface Diff {
  state: string;
  source?: string;
  machine_id?: string;
  session_id?: string;
  commit?: string;
  branch?: string;
  head?: string;
  base?: string;
  base_hash?: string;
  files: FileDiff[];
  added: number;
  deleted: number;
  files_truncated?: boolean;
  recorded: { branch?: string; commits: string[]; pr_url?: string; prs: PullRequest[] };
  pr?: PullRequest;
}

export interface Delivery {
  overview: Overview;
  reviews: Reviews;
  runs?: { total: number; items: Run[] };
  usage?: Usage;
  diff?: Diff;
}

/** What one part of the drawer shows: the last answer stays while a new one is read, and when it fails. */
export interface Loaded<T> {
  value?: T;
  busy: boolean;
  error?: string;
}

/** Reading a history or a diff may wait on a computer; the hub gives each part up to a minute and a half. */
const PART_TIMEOUT = 110_000;

const header = (manager?: string) => (manager ? { [MANAGER_HEADER]: manager } : undefined);

const read = (id: string, manager: string | undefined, signal: AbortSignal, query?: Record<string, string | string[]>) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) for (const one of [value].flat()) search.append(key, one);
  const tail = search.size ? `?${search}` : "";
  return api<Delivery>(`/xiumi/tasks/${encodeURIComponent(id)}/delivery${tail}`, { headers: header(manager), signal, ...(query && { timeout: PART_TIMEOUT }) });
};

export interface DeliveryReader {
  base: Loaded<Delivery>;
  gone: boolean;
  parts: { [P in Part]: Loaded<NonNullable<Delivery[P]>> };
  /** Reads the overview and the reviews again. */
  refresh: () => void;
  load: (part: Part) => void;
}

const IDLE = { runs: { busy: false }, usage: { busy: false }, diff: { busy: false } };

/** `version` changes when the task did, which reads the light half again; the parts are read again only when asked. It is
 *  absent until the task's row is known, and learning it is no change. */
export function useDelivery(id: string, manager: string | undefined, version: string | undefined): DeliveryReader {
  const [base, setBase] = useState<Loaded<Delivery>>({ busy: true });
  const [gone, setGone] = useState(false);
  const [parts, setParts] = useState<DeliveryReader["parts"]>(IDLE);
  const [turn, setTurn] = useState(0);
  const stop = useRef<AbortController>(undefined);
  const under = useRef(new Set<Part>());

  useEffect(() => {
    const running = new AbortController();
    stop.current = running;
    under.current = new Set();
    // What was read or being read belongs to another task; an aborted read would never say it ended.
    setBase({ busy: true });
    setParts(IDLE);
    return () => running.abort();
  }, [id, manager]);

  useEffect(() => {
    const once = new AbortController();
    setBase((held) => ({ ...held, busy: true }));
    read(id, manager, once.signal).then(
      (value) => {
        if (once.signal.aborted) return;
        setGone(false);
        setBase({ value, busy: false });
      },
      (e: unknown) => {
        if (once.signal.aborted) return;
        setGone(e instanceof ApiError && e.status === 404);
        setBase((held) => ({ value: held.value, busy: false, error: errorText(e) }));
      },
    );
    return () => once.abort();
  }, [id, manager, turn]);

  const known = useRef(version);
  useEffect(() => {
    if (version === undefined || version === known.current) return;
    const first = known.current === undefined;
    known.current = version;
    if (!first) setTurn((n) => n + 1);
  }, [version]);

  const load = useCallback(
    (part: Part) => {
      const running = stop.current;
      if (!running || under.current.has(part)) return;
      const mine = under.current;
      mine.add(part);
      setParts((held) => ({ ...held, [part]: { value: held[part].value, busy: true } }));
      read(id, manager, running.signal, { include: part }).then(
        (value) => {
          mine.delete(part);
          if (running.signal.aborted) return;
          // The hub read the task before the slow part, so what the drawer already shows may be newer.
          setBase((held) => (held.value ? held : { value, busy: held.busy }));
          setParts((held) => ({ ...held, [part]: { value: value[part], busy: false } }));
        },
        (e: unknown) => {
          mine.delete(part);
          if (!running.signal.aborted) setParts((held) => ({ ...held, [part]: { value: held[part].value, busy: false, error: errorText(e) } }));
        },
      );
    },
    [id, manager],
  );
  const refresh = useCallback(() => setTurn((n) => n + 1), []);
  return { base, gone, parts, refresh, load };
}

/** One file of a diff the first answer left out, from the place that answer read. */
export async function readFileDiff(id: string, manager: string | undefined, diff: Diff, file: FileDiff, signal: AbortSignal): Promise<FileDiff | undefined> {
  const got = await read(id, manager, signal, {
    include: "diff",
    path: [file.path, ...(file.old_path ? [file.old_path] : [])],
    machine_id: diff.machine_id ?? "",
    session_id: diff.session_id ?? "",
    source: diff.source ?? "",
    ...(diff.commit && { commit: diff.commit }),
    ...(diff.base_hash && { base: diff.base_hash }),
  });
  return got.diff?.files.find((f) => f.path === file.path);
}

export interface ItemsPage {
  items: Item[];
  has_more?: boolean;
  next_before_seq?: number;
}

export const readItems = (run: Pick<Run, "machine_id" | "session_id">, before: number | undefined, signal: AbortSignal): Promise<ItemsPage> =>
  api<ItemsPage>(`${sessionPath(run.machine_id, run.session_id)}/items?turns=20&lazy_images=1&include_before_clear=1${before === undefined ? "" : `&before_seq=${before}`}`, { signal, timeout: 45_000 });

/** Adds a note at the end of the task's notes, where its Agent reads it too. The notes are read just before the write
 *  and the write names the version it saw, so an edit made meanwhile is never lost; one clash is tried again. The hub
 *  leaves out a version that is still 0. */
export async function addNote(id: string, manager: string | undefined, text: string, now = new Date()): Promise<void> {
  const path = `/tasks/${encodeURIComponent(id)}`;
  const headers = header(manager);
  for (let attempt = 0; ; attempt++) {
    const { task } = await api<{ task: { notes?: string; state_revision?: number } }>(path, { headers });
    const mark = `**Note ${now.toISOString().replace(/\.\d+Z$/, "Z")}**`;
    const notes = `${(task.notes ?? "").trimEnd()}\n\n${mark}\n${text.trim()}`.trimStart();
    try {
      await api(path, { method: "PATCH", headers, json: { notes, expected_version: task.state_revision ?? 0 } });
      return;
    } catch (e) {
      if (attempt > 0 || !(e instanceof ApiError) || e.code !== "version_conflict") throw e;
    }
  }
}
