// The schedule: one bar per task over days, dragged to plan. Plain elements for the bars, so each can be reached and
// moved from the keyboard, over one SVG for the grid and the dependency lines.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { taskPhaseTone } from "../../features/tasks/cache";
import { formatDate, t } from "../../i18n";
import { cx } from "../../ui/atoms";
import { phaseOf, type Row } from "./model";
import { phaseLabel, TaskMenu, TaskTitle } from "./parts";
import { addDays, DAY_WIDTH, daysBetween, dependenciesOf, dragged, linkPath, rangeOf, ticksOf, type DragPart, type Span } from "./schedule";
import type { Scale } from "./types";
import { useView } from "./view";

const ROW = 36;
const PAGE = 100;

interface Drag {
  id: string;
  part: DragPart;
  x: number;
  days: number;
}

const dayLabel = (day: string, scale: Scale) =>
  formatDate(new Date(`${day}T00:00:00Z`), scale === "day" ? { day: "numeric", timeZone: "UTC" } : { month: "short", day: "numeric", timeZone: "UTC" });
const monthLabel = (day: string) => formatDate(new Date(`${day}T00:00:00Z`), { year: "numeric", month: "short", timeZone: "UTC" });

export function GanttView({ rows, scale }: { rows: readonly Row[]; scale: Scale }) {
  const view = useView();
  const { details, span: spanFor, today, readOnly } = view;
  const [limit, setLimit] = useState(PAGE);
  const [drag, setDrag] = useState<Drag | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const width = DAY_WIDTH[scale];

  const shown = useMemo(() => rows.slice(0, limit), [rows, limit]);
  const saved = shown.map((r) => spanFor(r));
  // the days on screen stay put while a bar is dragged
  const range = rangeOf(saved, today, scale);
  const spans = shown.map((r, i): Span => (drag?.id === r.task.id ? dragged(saved[i], drag.part, drag.days).span : saved[i]));
  const ticks = ticksOf(range.from, range.days, scale);
  const months = Array.from({ length: range.days }, (_, at) => ({ at, day: addDays(range.from, at) })).filter(({ at, day }) => at === 0 || day.endsWith("-01"));
  const links = useMemo(
    () => dependenciesOf(shown.map((r) => r.task), new Map([...details].map(([id, d]) => [id, (d.blocks ?? []).map((b) => b.id)]))),
    [shown, details],
  );
  const index = new Map(shown.map((r, i) => [r.task.id as string, i]));
  const x = (day: string) => Math.min(Math.max(daysBetween(range.from, day), 0), range.days) * width;
  const box = (s: Span) => {
    const left = x(s.start);
    return { left, width: Math.max(x(addDays(s.end, 1)) - left, width / 2) };
  };

  const todayX = x(today);
  const placed = useRef("");
  useLayoutEffect(() => {
    // once per scale: a refresh of the rows must not take the reader back
    if (placed.current === scale || !scroller.current) return;
    placed.current = scale;
    scroller.current.scrollLeft = Math.max(0, todayX - scroller.current.clientWidth / 2);
  }, [scale, todayX]);

  const commit = (row: Row, part: DragPart, days: number) => {
    if (days) view.schedule(row.task.id, dragged(spanFor(row), part, days).edit);
  };
  const latest = useRef<Drag | null>(null);
  const hold = (next: Drag | null) => {
    latest.current = next;
    setDrag(next);
  };
  useEffect(() => {
    if (!drag) return;
    const cancel = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      hold(null);
    };
    document.addEventListener("keydown", cancel, true);
    return () => document.removeEventListener("keydown", cancel, true);
  }, [drag]);

  const grab = (row: Row, part: DragPart) => ({
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      if (readOnly || e.button !== 0) return;
      e.stopPropagation();
      e.currentTarget.setPointerCapture?.(e.pointerId);
      hold({ id: row.task.id, part, x: e.clientX, days: 0 });
    },
    onPointerMove: (e: React.PointerEvent) => {
      const at = latest.current;
      if (!at || at.id !== row.task.id || at.part !== part) return;
      const days = Math.round((e.clientX - at.x) / width);
      if (days !== at.days) hold({ ...at, days });
    },
    onPointerUp: () => {
      const at = latest.current;
      if (!at || at.id !== row.task.id || at.part !== part) return;
      hold(null);
      commit(row, part, at.days);
    },
    onPointerCancel: () => hold(null),
  });
  const key = (row: Row) => (e: React.KeyboardEvent) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step || readOnly) return;
    e.preventDefault();
    commit(row, e.shiftKey ? "end" : e.altKey ? "start" : "move", step);
  };

  const height = shown.length * ROW;
  const inner = range.days * width;
  return (
    <div className="xp-scroll xp-gantt" ref={scroller}>
      <div className="xp-gantt-names">
        <div className="xp-gantt-head">{t("xiumi-projects.sort_title")}</div>
        {shown.map((r) => (
          <div key={r.task.id} className="xp-gantt-name" style={{ height: ROW }}>
            <TaskTitle task={r.task} />
            <TaskMenu row={r} />
          </div>
        ))}
      </div>
      <div className="xp-gantt-time" style={{ width: inner }}>
        <div className="xp-gantt-head" aria-hidden>
          {months.map((m, i) => (
            // a month cut short at the left edge has no room for its name beside the next one's
            (i > 0 || (months[1]?.at ?? range.days) * width > 80) && <span key={m.day} className="xp-gantt-month" style={{ left: m.at * width }}>{monthLabel(m.day)}</span>
          ))}
          {ticks.map((k) => (
            <span key={k.day} className={cx("xp-gantt-day", k.day === today && "xp-gantt-day-today")} style={{ left: k.at * width }}>
              {dayLabel(k.day, scale)}
            </span>
          ))}
        </div>
        <div className="xp-gantt-rows" style={{ height }}>
          <svg aria-hidden width={inner} height={height} className="xp-gantt-lines">
            {ticks.map((k) => (
              <line key={k.day} x1={k.at * width} x2={k.at * width} y1={0} y2={height} className={k.major ? "xp-grid-major" : "xp-grid"} />
            ))}
            <line x1={todayX + width / 2} x2={todayX + width / 2} y1={0} y2={height} className="xp-grid-today" />
            {links.map(({ from, to }) => {
              const a = index.get(from) ?? 0;
              const b = index.get(to) ?? 0;
              const before = box(spans[a]);
              const after = box(spans[b]);
              const y2 = b * ROW + ROW / 2;
              return (
                <g key={`${from}/${to}`} data-dependency={`${from}/${to}`} className={spans[b].start <= spans[a].end ? "xp-link xp-link-late" : "xp-link"}>
                  <path d={linkPath(before.left + before.width, a * ROW + ROW / 2, after.left, y2)} />
                  <path d={`M${after.left - 5} ${y2 - 4}L${after.left} ${y2}L${after.left - 5} ${y2 + 4}`} />
                </g>
              );
            })}
          </svg>
          {shown.map((r, i) => {
            const s = spans[i];
            const phase = phaseOf(r.task);
            const dates = t("xiumi-projects.date_range", { start: s.start, end: s.end });
            const at = box(s);
            return (
              <div
                key={r.task.id}
                role="group"
                tabIndex={0}
                aria-label={t("xiumi-projects.bar_label", { title: r.task.title, phase: phaseLabel(phase), dates })}
                aria-describedby={readOnly ? undefined : "xp-gantt-help"}
                title={dates}
                data-task={r.task.id}
                className={cx("xp-bar", `xp-tone-${taskPhaseTone(phase)}`, !r.meta.start_date && !r.meta.due_date && "xp-bar-derived", drag?.id === r.task.id && "xp-bar-drag", readOnly && "xp-bar-fixed")}
                style={{ top: i * ROW + 6, height: ROW - 12, left: at.left, width: at.width }}
                onKeyDown={key(r)}
                {...grab(r, "move")}
              >
                {!readOnly && <span className="xp-bar-edge" data-edge="start" {...grab(r, "start")} />}
                <span className="xp-bar-text">{drag?.id === r.task.id ? dates : r.task.title}</span>
                {!readOnly && <span className="xp-bar-edge xp-bar-edge-end" data-edge="end" {...grab(r, "end")} />}
              </div>
            );
          })}
        </div>
      </div>
      <p id="xp-gantt-help" className="sr-only">{t("xiumi-projects.gantt_help")}</p>
      {rows.length > limit && (
        <button type="button" className="xp-more" onClick={() => setLimit(limit + PAGE)}>
          {t("xiumi-projects.show_more", { count: rows.length - limit })}
        </button>
      )}
    </div>
  );
}
