import { useState } from "react";
import type { CoreTaskPhase } from "../../features/tasks";
import { t } from "../../i18n";
import { cx } from "../../ui/atoms";
import { BOARD_PHASES, phaseOf, type Row } from "./model";
import { PhaseDot, phaseLabel, TaskCard } from "./parts";
import { dropTarget, TASK_DRAG, useView } from "./view";

/** Cards drawn in a column before "Show more". */
const COLUMN = 50;

/** One phase's cards. Dropping a task here asks for that phase; what cannot be asked for is said, never forced. */
export function PhaseCell({ phase, rows, label }: { phase: CoreTaskPhase; rows: readonly Row[]; label?: string }) {
  const view = useView();
  const [over, setOver] = useState(false);
  const [limit, setLimit] = useState(COLUMN);
  const drop = view.readOnly
    ? {}
    : dropTarget([TASK_DRAG], setOver, (_, id) => {
        const task = view.tasks.get(id);
        if (task) view.move(task, phase);
      });
  return (
    <div role="group" aria-label={label ?? phaseLabel(phase)} data-phase={phase} className={cx("xp-cell", over && "xp-over")} {...drop}>
      {rows.slice(0, limit).map((r) => (
        <TaskCard key={r.task.id} row={r} />
      ))}
      {rows.length > limit && (
        <button type="button" className="xp-more" onClick={() => setLimit(limit + COLUMN)}>
          {t("xiumi-projects.show_more", { count: rows.length - limit })}
        </button>
      )}
    </div>
  );
}

export function PhaseHead({ phase, count }: { phase: CoreTaskPhase; count: number }) {
  return (
    <div className="xp-column-head">
      <PhaseDot phase={phase} />
      <h2>{phaseLabel(phase)}</h2>
      <span className="xp-muted">{count}</span>
    </div>
  );
}

export function BoardView({ rows }: { rows: readonly Row[] }) {
  const cancelled = rows.filter((r) => phaseOf(r.task) === "cancelled").length;
  return (
    <div className="xp-scroll">
      <div className="xp-board">
        {BOARD_PHASES.map((phase) => {
          const held = rows.filter((r) => phaseOf(r.task) === phase);
          return (
            <section key={phase} className="xp-column">
              <PhaseHead phase={phase} count={held.length} />
              <PhaseCell phase={phase} rows={held} />
            </section>
          );
        })}
      </div>
      {cancelled > 0 && <p className="xp-muted xp-foot">{t("xiumi-projects.cancelled_elsewhere", { count: cancelled })}</p>}
    </div>
  );
}
