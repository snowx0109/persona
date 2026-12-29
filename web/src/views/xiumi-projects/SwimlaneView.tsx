import { BOARD_PHASES, bucketsOf, phaseOf, type Row } from "./model";
import { PhaseCell, PhaseHead } from "./BoardView";
import { bucketLabel, phaseLabel } from "./parts";
import type { Lane } from "./types";
import { useView } from "./view";

/** The board cut across: phases side by side, one lane for each priority, computer, parent or project. */
export function SwimlaneView({ rows, lane }: { rows: readonly Row[]; lane: Lane }) {
  const view = useView();
  const open = rows.filter((r) => phaseOf(r.task) !== "cancelled");
  return (
    <div className="xp-scroll">
      <div className="xp-lanes">
        <div className="xp-lane-cells xp-lane-heads">
          {BOARD_PHASES.map((phase) => (
            <PhaseHead key={phase} phase={phase} count={open.filter((r) => phaseOf(r.task) === phase).length} />
          ))}
        </div>
        {bucketsOf(open, lane).map((b) => {
          const name = bucketLabel(view, lane, b.key);
          return (
            <section key={b.key} aria-label={name} className="xp-lane">
              <h3 className="xp-lane-name">
                <span>{name}</span>
                <span className="xp-muted">{b.rows.length}</span>
              </h3>
              <div className="xp-lane-cells">
                {BOARD_PHASES.map((phase) => (
                  <PhaseCell key={phase} phase={phase} label={`${name}, ${phaseLabel(phase)}`} rows={b.rows.filter((r) => phaseOf(r.task) === phase)} />
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
