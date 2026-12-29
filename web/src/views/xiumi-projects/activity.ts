// What happened in a project, told from its tasks' own records: the lifecycle timeline, the Agents sent, the reviews
// and what is blocked now. Pure.
import type { TaskDetailsResponse, TaskSummary, TaskTimeline } from "../../features/tasks";

export const EVENT_KINDS = [
  "created", "started", "delivered", "closed", "cancelled", "reopened", "dispatched",
  "review_accepted", "review_rework", "review_needs_user", "review_parked", "review_cancelled", "blocked", "needs_you",
] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

export interface ActivityEvent {
  key: string;
  at: string;
  kind: EventKind;
  task: TaskSummary;
  /** The computer of an Agent sent. */
  machine?: string;
  /** The reviewer's or the block's own words. */
  note?: string;
}

const known = (kind: string): EventKind | undefined => EVENT_KINDS.find((k) => k === kind);

export function eventsOf(task: TaskSummary, timeline: TaskTimeline | undefined, details: TaskDetailsResponse | undefined): ActivityEvent[] {
  const out: ActivityEvent[] = [];
  const add = (kind: EventKind | undefined, at: string | undefined, more: Pick<ActivityEvent, "machine" | "note"> = {}) => {
    if (kind && at && !Number.isNaN(Date.parse(at))) out.push({ key: `${task.id}/${kind}/${at}/${out.length}`, at, kind, task, ...more });
  };
  if (timeline) for (const e of timeline.events) add(known(e.kind), e.at);
  else {
    // without its timeline a task still says when it began and ended
    add("created", task.created_at);
    add("reopened", task.reopened_at);
    add(task.phase === "cancelled" ? "cancelled" : "closed", task.cancelled_at ?? task.done_at);
  }
  for (const agent of details?.task.agents ?? []) add("dispatched", agent.linked_at, { machine: agent.machine_id });
  for (const review of details?.task.supervision?.reviews ?? []) add(known(`review_${review.verdict}`), review.at, { note: review.note ?? review.reason });
  if (task.phase === "waiting") add("blocked", task.wait?.since, { note: task.wait?.blocked_by?.map((b) => b.title).join(", ") || task.wait?.reason });
  if (task.phase === "needs_you") add("needs_you", task.needs?.since);
  return out;
}

/** Newest first. Tasks not read yet were last updated at `before`, so what is older than that could have gaps: it is
 *  held back until they are read. */
export function merged(events: readonly ActivityEvent[], before: string | undefined): ActivityEvent[] {
  const from = before ? Date.parse(before) : -Infinity;
  return events.filter((e) => Date.parse(e.at) >= from).sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || (a.key < b.key ? -1 : 1));
}
