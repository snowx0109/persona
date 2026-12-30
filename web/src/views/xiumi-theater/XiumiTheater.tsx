// The dispatch theater beside a direction's conversation and the main one: the conversation at the lead's desk, the Agents
// it sent out at theirs, and what waits for one of them or for the user. It has a column of its own, so nothing of the chat
// is ever under it; where there is no room for that it is one line over the chat. It only reads: every click goes where the
// task tray's own rows go.
import { Component, memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { t } from "../../i18n";
import { activityOf, sessionTitle } from "../../lib/format";
import { openAgent, openTask } from "../../lib/handoff";
import type { Session } from "../../lib/types";
import { useStore } from "../../lib/store";
import { useMedia } from "../../lib/viewport";
import { Menu, type MenuItem } from "../../ui/atoms";
import { Icon } from "../../ui/icons";
import { REDUCE } from "../../ui/stream/motion";
import { setTheaterCollapsed, useTheaterCollapsed } from "./collapsed";
import { Details } from "./Details";
import { useRoom, useStrip } from "./room";
import { assignDesks, type Seating } from "./seats";
import { Stage } from "./Stage";
import { Summary } from "./Summary";
import { openTarget } from "./targets";
import type { Decision, DeskId, Scene } from "./types";
import { useScene } from "./use-scene";
import type { TheaterProps } from "./XiumiTheaterSlot";
import "./theater.css";

const NOBODY: Seating = { desks: {}, overflow: [] };

/** The desk each worker had when the scene was last drawn, so that it stays there; nobody is seated in a `brief` one. */
function useDesks(workers: Scene["workers"], brief: boolean) {
  const before = useRef<ReadonlyMap<string, DeskId>>(new Map());
  const seating = useMemo(() => (brief ? NOBODY : assignDesks(workers, before.current)), [workers, brief]);
  useEffect(() => {
    if (seating === NOBODY) return;
    before.current = new Map(Object.entries(seating.desks).map(([desk, agent]) => [agent.key, desk as DeskId]));
  }, [seating]);
  return seating.desks;
}

function Theater({ mid, sid, asks, directionName }: TheaterProps) {
  const box = useRef<HTMLElement>(null);
  const room = useRoom(box);
  const collapsed = useTheaterCollapsed();
  const still = useMedia(REDUCE);
  const [menu, setMenu] = useState<HTMLElement | null>(null); // what the list of all that waits hangs from
  const [details, setDetails] = useState(false);
  const open = room === "beside" && !collapsed;
  const brief = !menu && !open && !details;
  const scene = useScene(mid, sid, asks, brief);
  const { workers, standby, queue, decisions } = scene;
  const desks = useDesks(workers, brief);
  const isMain = useStore((s) => s.assistant?.main === sid);
  const self = useStore((s): Session | undefined => s.assistant?.conversations.find((c) => c.session_id === sid) ?? s.sessions[mid]?.find((c) => c.session_id === sid));
  const now = Date.now();
  const strip = useStrip(box, room === "strip");

  // the number of the latest click, the one that opens a list included: a card still being brought up for an earlier one is
  // left where it is
  const latest = useRef(0);
  const claim = () => {
    const mine = ++latest.current;
    return () => latest.current === mine;
  };
  useEffect(() => () => { latest.current++; }, []);

  const leadWorking = self !== undefined && activityOf(self) === "working";
  const lead = {
    // a direction goes by its own name; its session's title is only what the first message made of it
    name: (!isMain && directionName) || (isMain || !self ? t("xiumi-theater.lead") : sessionTitle(self)),
    line: workers.length ? t("xiumi-theater.lead_dispatch", { count: workers.length }) : t(leadWorking ? "xiumi-theater.lead_busy" : "xiumi-theater.lead_calm"),
    dispatching: leadWorking || workers.length > 0,
  };
  /** Does what a click asked for, with the details out of its way. */
  const leaving = <Of,>(go: (it: Of) => void) => (it: Of) => {
    setDetails(false);
    go(it);
  };
  const visit = (decision: Decision) => void openTarget(decision.target, { mid, sid, asks, box: box.current, current: claim() });
  const decide = (anchor: HTMLElement) => (decisions.length === 1 ? visit(decisions[0]) : setMenu((now) => (now ? null : anchor)));
  // drawn from the scene as it is now, so that a list left open says what has changed since
  const items: MenuItem[] = menu ? decisions.map((decision) => ({
    key: decision.key, label: decision.title || t("xiumi-theater.waiting"), state: "needs_you", onSelect: () => visit(decision),
  })) : [];
  const empty = menu !== null && !items.length;
  useEffect(() => { if (empty) setMenu(null); }, [empty]);

  // What opened the details may be gone by the time they close: the window has another width, or the number is 0 now. The
  // dialog then leaves the focus on nothing, and it goes to what opens them now.
  const shown = useRef(false);
  useEffect(() => {
    if (shown.current && !details) {
      const active = document.activeElement;
      const lost = !active || active === document.body || active.closest('[role="dialog"]')?.querySelector(".xth-details");
      const next = [strip, box.current].map((el) => el?.querySelector<HTMLElement>("[data-details]")).find(Boolean);
      if (lost) next?.focus({ preventScroll: true });
    }
    shown.current = details;
  }, [details, strip]);

  const line = (
    <Summary more={room === "strip"} working={workers.filter((agent) => agent.state === "working").length} waiting={decisions.length} queued={queue.length}
      menu={decisions.length > 1 ? menu !== null : undefined} onDetails={() => setDetails(true)} onDecide={decide} />
  );
  const go = leaving(({ mid, sid }: { mid: string; sid: string }) => openAgent(mid, sid));
  return (
    <section ref={box} className="xth xth-side" data-testid="xiumi-theater" data-room={room} data-open={open || undefined}
      aria-label={t("xiumi-theater.title")} onClickCapture={claim}>
      {open && (
        <div className="xth-column">
          <Stage lead={lead} desks={desks} standby={standby[0]} still={still} paused={details} now={now} onOpen={go} />
          <div className="xth-tools">
            <button type="button" aria-label={t("xiumi-theater.enlarge")} title={t("xiumi-theater.enlarge")} data-details aria-haspopup="dialog" onClick={() => setDetails(true)}><Icon name="maximize-2" size={14} /></button>
            <button type="button" aria-label={t("xiumi-theater.collapse")} title={t("xiumi-theater.collapse")} onClick={() => setTheaterCollapsed(true)}><Icon name="chevron-right" size={15} /></button>
          </div>
          {line}
        </div>
      )}
      {room === "beside" && collapsed && (
        <button type="button" className="xth-reopen" data-details aria-label={t("xiumi-theater.expand")} title={t("xiumi-theater.expand")}
          data-waiting={decisions.length > 0 || undefined} onClick={() => setTheaterCollapsed(false)}><Icon name="panel-right" size={15} /></button>
      )}
      {strip && createPortal(<div className="xth xth-strip" data-testid="xiumi-theater-strip">{line}</div>, strip)}
      <Details open={details} scene={scene} lead={lead} desks={desks} still={still} now={now} onClose={() => setDetails(false)}
        onAgent={go} onDecision={leaving(visit)} onTask={leaving((work) => openTask(work.id, work.manager))} />
      {menu && !empty && <Menu items={items} anchor={menu} width={280} maxHeight={360} onClose={() => setMenu(null)} />}
    </section>
  );
}

/** A theater that fails is gone; the chat beside it stays. */
class TheaterBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    console.error("the dispatch theater failed", error);
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

/** The same conversation with the same cards, whichever list holds them. */
const sameTheater = (a: TheaterProps, b: TheaterProps) =>
  a.mid === b.mid && a.sid === b.sid && a.directionName === b.directionName && a.asks.length === b.asks.length && a.asks.every((ask, at) => ask === b.asks[at]);

/** Kept from the chat's own renders, of which a streaming reply makes dozens a second. */
export const XiumiTheater = memo(function XiumiTheater(props: TheaterProps) {
  return <TheaterBoundary key={`${props.mid}/${props.sid}`}><Theater {...props} /></TheaterBoundary>;
}, sameTheater);
