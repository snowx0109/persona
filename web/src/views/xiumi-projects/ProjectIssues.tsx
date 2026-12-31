// The task area: one toolbar over four layouts of the same rows. The arrangement is the user's and follows them to
// every project; the filters are for this visit.
import { useMemo, useState } from "react";
import { t } from "../../i18n";
import { SearchField } from "../../ui/SearchField";
import { Segmented } from "../assistant/parts";
import { setPrefs } from "./api";
import { BoardView } from "./BoardView";
import { GanttView } from "./GanttView";
import { BOARD_PHASES, matches, NO_FILTERS, NONE, PRIORITIES, sortRows, UNREAD, type Filters, type Row } from "./model";
import { Choice, phaseLabel } from "./parts";
import { SwimlaneView } from "./SwimlaneView";
import { TableView } from "./TableView";
import { ALL, GROUPS, LANES, LAYOUTS, SCALES, SORTS, UNFILED } from "./types";
import { MAX_DETAILS } from "./use-project-tasks";
import { useView } from "./view";

export function ProjectIssues({ place, rows, reading, failed, stale, skipped }: { place: string; rows: readonly Row[]; reading: number; failed: number; stale: number; skipped: number }) {
  const { prefs, span, machineName } = useView();
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const layout = prefs.layout ?? "board";
  const lane = prefs.lane ?? "priority";
  const sort = prefs.sort ?? "updated";
  const desc = prefs.sort_desc ?? true;
  const scale = prefs.scale ?? "day";
  const only = (change: Partial<Filters>) => setFilters((held) => ({ ...held, ...change }));
  // the lanes by project would be a single one inside a project
  const lanes = LANES.filter((l) => l !== "project" || place === ALL);
  const shownLane = lanes.includes(lane) ? lane : "priority";

  const machines = useMemo(() => [...new Set(rows.flatMap((r) => r.machine ?? []))].sort((a, b) => machineName(a).localeCompare(machineName(b))), [rows, machineName]);
  const unread = rows.some((r) => r.unread);
  // a machine no longer among the rows cannot stay chosen: its option is gone and every row would be hidden
  const machine = filters.machine === NONE || (unread && filters.machine === UNREAD) || machines.includes(filters.machine) ? filters.machine : "";
  const found = sortRows(rows.filter((r) => matches(r, { ...filters, machine: layout === "board" ? "" : machine })), sort, desc, span, machineName);

  return (
    <div className="xp-issues">
      <div className="xp-toolbar">
        <Segmented value={layout} label={t("xiumi-projects.layout")} options={LAYOUTS.map((v) => ({ v, label: t(`xiumi-projects.layout_${v}`) }))} onChange={(v) => setPrefs({ layout: v })} />
        <SearchField value={filters.text} onChange={(text) => only({ text })} placeholder={t("xiumi-projects.search")} className="xp-search" />
        {(layout === "table" || layout === "gantt") && (
          <Choice label={t("xiumi-projects.filter_phase")} value={filters.phase} onChange={(phase) => only({ phase })} options={[["", t("xiumi-projects.any")], ...[...BOARD_PHASES, "cancelled" as const].map((p) => [p, phaseLabel(p)] as const)]} />
        )}
        <Choice label={t("xiumi-projects.filter_priority")} value={filters.priority} onChange={(priority) => only({ priority })} options={[["", t("xiumi-projects.any")], ...PRIORITIES.map((p) => [p, t(`xiumi-projects.priority_${p}`)] as const)]} />
        {layout !== "board" && (
          <Choice label={t("xiumi-projects.filter_machine")} value={machine} onChange={(v) => only({ machine: v })} options={[["", t("xiumi-projects.any")], ...machines.map((m) => [m, machineName(m)] as const), [NONE, t("xiumi-projects.no_machine")], ...(unread ? [[UNREAD, t("xiumi-projects.machine_unread")] as const] : [])]} />
        )}
        {layout === "table" && <Choice label={t("xiumi-projects.group")} value={prefs.group ?? "none"} onChange={(group) => setPrefs({ group })} options={GROUPS.map((g) => [g, t(`xiumi-projects.group_${g}`)] as const)} />}
        {layout === "swimlane" && <Choice label={t("xiumi-projects.lane")} value={shownLane} onChange={(v) => setPrefs({ lane: v })} options={lanes.map((l) => [l, t(`xiumi-projects.lane_${l}`)] as const)} />}
        {layout !== "table" && (
          <Choice label={t("xiumi-projects.sort")} value={sort} onChange={(v) => setPrefs({ sort: v, sort_desc: v === "updated" })} options={SORTS.map((s) => [s, t(`xiumi-projects.sort_${s}`)] as const)} />
        )}
        {layout === "gantt" && <Segmented value={scale} label={t("xiumi-projects.scale")} options={SCALES.map((v) => ({ v, label: t(`xiumi-projects.scale_${v}`) }))} onChange={(v) => setPrefs({ scale: v })} />}
        {reading > 0 && <span role="status" className="xp-muted">{t("xiumi-projects.reading_details", { count: reading })}</span>}
        {!reading && failed > 0 && <span role="status" className="xp-muted">{t("xiumi-projects.details_failed", { count: failed })}</span>}
        {!reading && stale > 0 && <span role="status" className="xp-muted">{t("xiumi-projects.details_stale", { count: stale })}</span>}
        {skipped > 0 && <span role="status" className="xp-muted">{t("xiumi-projects.details_skipped", { count: skipped, most: MAX_DETAILS })}</span>}
      </div>
      {!found.length && layout !== "board" ? (
        <p className="xp-empty">{t(rows.length ? "xiumi-projects.no_matches" : place === UNFILED ? "xiumi-projects.nothing_unfiled" : "xiumi-projects.no_tasks")}</p>
      ) : layout === "board" ? (
        <BoardView rows={found} />
      ) : layout === "table" ? (
        <TableView rows={found} group={prefs.group ?? "none"} sort={sort} desc={desc} />
      ) : layout === "swimlane" ? (
        <SwimlaneView rows={found} lane={shownLane} />
      ) : (
        <GanttView rows={found} scale={scale} />
      )}
    </div>
  );
}
