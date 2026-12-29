// The days of the Gantt chart. A day is a local calendar date written YYYY-MM-DD: such dates compare as text and never
// move with the time zone, and all arithmetic goes through UTC, where every day is as long as the next.
import type { TaskSummary } from "../../features/tasks";
import type { Row } from "./model";
import type { Scale } from "./types";

const DAY_MS = 86_400_000;

const toMs = (day: string) => Date.parse(`${day}T00:00:00Z`);
const pad = (n: number) => String(n).padStart(2, "0");

export const isDay = (text: string | undefined): text is string => Boolean(text && /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(toMs(text)));

/** The local day of a moment; undefined when it is absent or unreadable. */
export function dayOf(at: string | number | undefined): string | undefined {
  const d = new Date(at ?? NaN);
  return Number.isNaN(d.getTime()) ? undefined : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export const addDays = (day: string, n: number): string => new Date(toMs(day) + n * DAY_MS).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string): number => Math.round((toMs(to) - toMs(from)) / DAY_MS);

export interface Span {
  start: string;
  end: string;
}

/** When a task runs: the dates set by hand, else from its creation to its due time, its end, or today. A bar is at least
 *  one day long; when the two disagree, a date set by hand stays and the worked out one gives way. */
export function spanOf(row: Pick<Row, "task" | "meta">, today: string): Span {
  const { task, meta } = row;
  const start = isDay(meta.start_date) ? meta.start_date : (dayOf(task.created_at) ?? today);
  const end = isDay(meta.due_date) ? meta.due_date : (dayOf(task.due_at) ?? dayOf(task.done_at) ?? dayOf(task.cancelled_at) ?? today);
  if (end >= start) return { start, end };
  return isDay(meta.due_date) && !isDay(meta.start_date) ? { start: end, end } : { start, end: start };
}

export type DragPart = "move" | "start" | "end";

/** The dates after dragging a part of a bar by whole days, with only the changed ones named for the hub. An edge stops
 *  at the other edge. */
export function dragged(span: Span, part: DragPart, days: number): { span: Span; edit: { start_date?: string; due_date?: string } } {
  if (part === "move") {
    const next = { start: addDays(span.start, days), end: addDays(span.end, days) };
    return { span: next, edit: { start_date: next.start, due_date: next.end } };
  }
  if (part === "start") {
    const moved = addDays(span.start, days);
    const start = moved > span.end ? span.end : moved;
    // the end is sent along: a worked out end (today) would otherwise drift away from the bar just drawn
    return { span: { start, end: span.end }, edit: { start_date: start, due_date: span.end } };
  }
  const moved = addDays(span.end, days);
  const end = moved < span.start ? span.start : moved;
  return { span: { start: span.start, end }, edit: { start_date: span.start, due_date: end } };
}

/** How wide a day is drawn. */
export const DAY_WIDTH: Record<Scale, number> = { day: 28, week: 8 };
/** The longest range drawn: older bars are cut at the left edge rather than making the chart endless. */
const MAX_DAYS: Record<Scale, number> = { day: 180, week: 730 };

/** The days the chart covers: every bar and today, with some room to drag into. */
export function rangeOf(spans: readonly Span[], today: string, scale: Scale): { from: string; days: number } {
  let from = today;
  let to = today;
  for (const s of spans) {
    if (s.start < from) from = s.start;
    if (s.end > to) to = s.end;
  }
  from = addDays(from, -3);
  to = addDays(to, scale === "day" ? 14 : 42);
  const most = MAX_DAYS[scale];
  if (daysBetween(from, to) + 1 > most) {
    // keep today in view: what is cut is the past first, then the far future
    const earliest = addDays(today, -Math.floor(most / 2));
    if (from < earliest) from = earliest;
    if (daysBetween(from, to) + 1 > most) to = addDays(from, most - 1);
  }
  return { from, days: daysBetween(from, to) + 1 };
}

export interface Tick {
  day: string;
  /** Days from the left edge. */
  at: number;
  /** A line that starts a month (day scale: or a week), drawn stronger. */
  major: boolean;
}

/** The dated lines: every day or every Monday. */
export function ticksOf(from: string, days: number, scale: Scale): Tick[] {
  const ticks: Tick[] = [];
  for (let at = 0; at < days; at++) {
    const day = addDays(from, at);
    const monday = new Date(toMs(day)).getUTCDay() === 1;
    if (scale === "week" && !monday) continue;
    ticks.push({ day, at, major: scale === "day" ? monday : Number(day.slice(8)) <= 7 });
  }
  return ticks;
}

export interface Dependency {
  from: string;
  to: string;
}

/** The "must finish first" pairs among the drawn tasks: what each waiting task names, and what each task's details say
 *  it holds up. */
export function dependenciesOf(tasks: readonly TaskSummary[], blocks: ReadonlyMap<string, readonly string[]>): Dependency[] {
  const drawn = new Set<string>(tasks.map((t) => t.id));
  const pairs = new Map<string, Dependency>();
  const add = (from: string, to: string) => {
    if (from !== to && drawn.has(from) && drawn.has(to)) pairs.set(`${from}\u0000${to}`, { from, to });
  };
  for (const task of tasks) {
    for (const by of task.wait?.blocked_by ?? []) add(by.id, task.id);
    for (const held of blocks.get(task.id) ?? []) add(task.id, held);
  }
  return [...pairs.values()];
}

/** The line from the end of one bar to the start of another, in right angles. It leaves and arrives level; when the
 *  second bar starts too soon for that it goes back between the rows. */
export function linkPath(x1: number, y1: number, x2: number, y2: number): string {
  const out = 8;
  if (x2 - x1 >= out * 2) return `M${x1} ${y1}H${x1 + out}V${y2}H${x2}`;
  const between = (y1 + y2) / 2;
  return `M${x1} ${y1}H${x1 + out}V${between}H${x2 - out}V${y2}H${x2}`;
}
