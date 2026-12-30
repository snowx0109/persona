// Pinned's rows under a heading per tag (../SidebarDirections.tsx loads it once a pinned chat has one). The section draws
// the rows and owns their order; this only decides which heading each one goes under.
import { useMemo, useRef, useState, type ComponentType, type ReactNode } from "react";
import { t } from "../../i18n";
import type { SidebarDirectionEntry } from "../../lib/direction-conversations";
import type { LeaderCounts } from "../../lib/direction-names";
import { hasFoldedCounts } from "../../lib/folded-counts";
import { unreadShown } from "../../lib/session-unread";
import { directionFoldedCounts } from "../../lib/sidebar-directions";
import { useStore } from "../../lib/store";
import { useFolded } from "../../lib/use-folded";
import { Collapse } from "../../ui/atoms";
import { StateTally } from "../../ui/StatusMark";
import { GroupCount } from "../SidebarParts";
import { pinnedTagFoldKey, pinnedTagGroups, UNTAGGED, type PinnedTagGroup } from "./groups";

export interface PinnedTagGroupsProps {
  directions: readonly SidebarDirectionEntry[];
  /** The section's own rows, one for each of `directions` and in its order. */
  rows: readonly ReactNode[];
  /** The open chat's id: its group opens to show it. */
  activeId?: string;
  counts: ReadonlyMap<string, LeaderCounts>;
  /** The section's own kind of heading. */
  Heading: ComponentType<{ label: string; folded: boolean; onToggle: () => void; tally?: ReactNode; trailing?: ReactNode }>;
}

export default function PinnedTagGroups({ directions, rows, activeId, counts, Heading }: PinnedTagGroupsProps) {
  const chosen = useStore((s) => s.assistant?.conversation_tag_filters);
  const groups = useMemo(() => pinnedTagGroups(directions, chosen), [directions, chosen]);
  const rowOf = useMemo(() => new Map(directions.map((entry, at) => [entry.id, rows[at]])), [directions, rows]);
  // A row's group follows its tags, so a drop in another group could not keep it there: the section never hears of one.
  const draggedFrom = useRef<string | null>(null);
  const [outside, setOutside] = useState(false);
  const foreign = (tag: string) => draggedFrom.current !== null && draggedFrom.current !== tag;
  const dragEnd = () => {
    draggedFrom.current = null;
    setOutside(false);
  };
  return (
    // data-pin-order: a held row dropped in its group still moves in the whole order (../assistant/hold-arrange.ts)
    <div
      data-pin-order={JSON.stringify(directions.map((entry) => entry.id))}
      className={outside ? "[&_[data-direction-drop-line]]:hidden" : undefined}
      onDragEndCapture={dragEnd}
    >
      {groups.map((group) => (
        <div
          key={group.tag}
          data-pinned-tag-group={group.tag}
          onDragStartCapture={() => { draggedFrom.current = group.tag; }}
          onDragOverCapture={(e) => {
            const out = foreign(group.tag);
            setOutside(out);
            if (out) e.stopPropagation();
          }}
          onDropCapture={(e) => {
            if (foreign(group.tag)) e.stopPropagation();
            dragEnd();
          }}
        >
          <TagGroup group={group} counts={counts} Heading={Heading} holds={group.entries.some((entry) => entry.id === activeId) && activeId}>
            {group.entries.map((entry) => rowOf.get(entry.id))}
          </TagGroup>
        </div>
      ))}
    </div>
  );
}

function TagGroup({ group, counts, Heading, holds, children }: Pick<PinnedTagGroupsProps, "counts" | "Heading"> & { group: PinnedTagGroup; holds?: string | false; children: ReactNode }) {
  const [folded, toggle] = useFolded(pinnedTagFoldKey(group.tag), false, { holds });
  const name = group.tag === UNTAGGED ? t("xiumi-sidebar.uncategorized") : group.tag;
  const tally = folded ? directionFoldedCounts(group.entries, counts, unreadShown) : null;
  return (
    <>
      <div className="sidebar-indent">
        <Heading
          label={name}
          folded={folded}
          onToggle={toggle}
          tally={tally && hasFoldedCounts(tally) ? <StateTally chats counts={tally} /> : undefined}
          trailing={<GroupCount n={group.entries.length} label={t("conversation-groups.group_count", { name, count: group.entries.length })} className="shrink-0" />}
        />
      </div>
      <Collapse open={!folded} sidebarFold>
        <div inert={folded || undefined}>{children}</div>
      </Collapse>
    </>
  );
}
