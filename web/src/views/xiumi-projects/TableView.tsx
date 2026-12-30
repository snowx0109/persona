import { Fragment, useState } from "react";
import { t } from "../../i18n";
import { ago } from "../../lib/format";
import { cx } from "../../ui/atoms";
import { Icon } from "../../ui/icons";
import { setPrefs } from "./api";
import { bucketsOf, phaseOf, priorityOf, type Row } from "./model";
import { bucketLabel, PhaseDot, phaseLabel, TaskMenu, TaskTitle, WorkflowBadge } from "./parts";
import { SORTS, type Group, type Sort } from "./types";
import { TASK_DRAG, useView } from "./view";

const PAGE = 100;

export function TableView({ rows, group, sort, desc }: { rows: readonly Row[]; group: Group; sort: Sort; desc: boolean }) {
  const view = useView();
  const [limit, setLimit] = useState(PAGE);
  const shown = rows.slice(0, limit);
  const groups = group === "none" ? [{ key: "", rows: shown }] : bucketsOf(shown, group);
  const line = (row: Row) => {
    const span = view.span(row);
    const phase = phaseOf(row.task);
    return (
      <tr
        key={row.task.id}
        draggable={!view.readOnly}
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData(TASK_DRAG, row.task.id);
        }}
      >
        <td>
          <TaskTitle task={row.task} />
        </td>
        <td>
          <span className="xp-phase">
            <PhaseDot phase={phase} />
            {phaseLabel(phase)}
            <WorkflowBadge row={row} />
          </span>
        </td>
        <td>{t(`xiumi-projects.priority_${priorityOf(row.task)}`)}</td>
        <td title={row.machine && view.machineName(row.machine)} className={cx(!row.machine && "xp-muted")}>
          {row.machine ? view.machineName(row.machine) : t(row.unread ? "xiumi-projects.machine_unread" : "xiumi-projects.no_machine")}
          {row.model && <span className="xp-model">{row.model}</span>}
        </td>
        <td>{span.start}</td>
        <td className={cx(!row.meta.due_date && !row.task.due_at && "xp-muted")}>{row.meta.due_date || row.task.due_at ? span.end : t("xiumi-projects.none")}</td>
        <td>{ago(row.task.updated_at)}</td>
        <td>
          <TaskMenu row={row} />
        </td>
      </tr>
    );
  };
  return (
    <div className="xp-scroll">
      <table className="xp-table">
        <thead>
          <tr>
            {SORTS.map((s) => (
              <th key={s} scope="col" aria-sort={sort === s ? (desc ? "descending" : "ascending") : undefined}>
                <button type="button" onClick={() => setPrefs(sort === s ? { sort_desc: !desc } : { sort: s, sort_desc: s === "updated" })}>
                  {t(`xiumi-projects.sort_${s}`)}
                  {sort === s && <Icon name={desc ? "arrowDown" : "arrowUp"} size={12} />}
                </button>
              </th>
            ))}
            <th scope="col">
              <span className="sr-only">{t("xiumi-projects.actions")}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {groups.map((g) => (
            <Fragment key={g.key}>
              {group !== "none" && (
                <tr className="xp-table-group">
                  <th scope="rowgroup" colSpan={SORTS.length + 1}>
                    {bucketLabel(view, group, g.key)} <span className="xp-muted">{g.rows.length}</span>
                  </th>
                </tr>
              )}
              {g.rows.map(line)}
            </Fragment>
          ))}
        </tbody>
      </table>
      {rows.length > limit && (
        <button type="button" className="xp-more" onClick={() => setLimit(limit + PAGE)}>
          {t("xiumi-projects.show_more", { count: rows.length - limit })}
        </button>
      )}
    </div>
  );
}
