// The dispatch theater over a direction's conversation and the main one: the conversation at the lead's desk, the Agents
// it sent out at theirs, and what waits for one of them or for the user. It only reads; every click goes where the task
// tray's own rows go.
import { Component, memo, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { t } from "../../i18n";
import { activityOf, sessionTitle } from "../../lib/format";
import { openAgent, openTask } from "../../lib/handoff";
import type { Interaction, Session } from "../../lib/types";
import { useStore } from "../../lib/store";
import { useMedia } from "../../lib/viewport";
import { Menu, type MenuItem } from "../../ui/atoms";
import { Icon } from "../../ui/icons";
import { REDUCE } from "../../ui/stream/motion";
import { setTheaterCollapsed, useTheaterCollapsed } from "./collapsed";
import { assignDesks, DESKS, type Seating } from "./seats";
import { Stage } from "./Stage";
import { useStageWidth } from "./stage-size";
import { atHome, openTarget, sameCard } from "./targets";
import type { DeskId, Scene, TheaterAgent } from "./types";
import { useScene } from "./use-scene";
import { reasonWord, roleWord } from "./words";
import { sameTheater, type TheaterProps } from "./XiumiTheaterSlot";
import "./theater.css";

type Listing = "agents" | "queue" | "decisions" | "everything";

const CHIPS = 3;
const NOBODY: Seating = { desks: {}, overflow: [] };
const FOLD_MS = 400; // the fold's transition in theater.css, and a little more

const agentRow = (agent: TheaterAgent): MenuItem => ({
  key: agent.key, label: agent.job || agent.name, tip: agent.job || undefined,
  detail: [agent.name, roleWord(agent.role)].filter(Boolean).join(" · "),
  state: agent.state === "waiting" ? "needs_you" : agent.state === "working" ? "working" : "idle",
  onSelect: () => openAgent(agent.mid, agent.sid),
});

const queueRows = (queue: Scene["queue"]): MenuItem[] =>
  queue.map((work) => ({ key: work.key, label: work.title, detail: reasonWord(work), onSelect: () => openTask(work.id, work.manager) }));

/** The desk each worker had when the scene was last drawn, so that it stays there; nobody is seated in a `brief` one. */
function useDesks(workers: Scene["workers"], brief: boolean) {
  const before = useRef<ReadonlyMap<string, DeskId>>(new Map());
  const seating = useMemo(() => (brief ? NOBODY : assignDesks(workers, before.current)), [workers, brief]);
  useEffect(() => {
    if (seating === NOBODY) return;
    before.current = new Map(Object.entries(seating.desks).map(([desk, agent]) => [agent.key, desk as DeskId]));
  }, [seating]);
  return seating;
}

/** `open`, held for the time the fold takes to close. */
function useFolding(open: boolean): boolean {
  const [held, setHeld] = useState(open);
  useEffect(() => {
    if (open) {
      setHeld(true);
      return;
    }
    const timer = window.setTimeout(() => setHeld(false), FOLD_MS);
    return () => window.clearTimeout(timer);
  }, [open]);
  return open || held;
}

function Theater({ mid, sid, asks }: TheaterProps) {
  const box = useRef<HTMLElement>(null);
  const width = useStageWidth(box);
  const collapsed = useTheaterCollapsed();
  const still = useMedia(REDUCE);
  const [menu, setMenu] = useState<{ kind: Listing; anchor: HTMLElement } | null>(null);
  const narrow = width === 0;
  // the card it folded for, which had no room under it; the choice the user saved stays as it is
  const [aside, setAside] = useState<Interaction | null>(null);
  const open = !collapsed && !aside && !narrow;
  const staged = useFolding(open);
  const brief = !menu && (narrow || !staged);
  const { workers, standby, queue, decisions } = useScene(mid, sid, asks, brief);
  const { desks, overflow } = useDesks(workers, brief);
  const isMain = useStore((s) => s.assistant?.main === sid);
  const self = useStore((s): Session | undefined => s.assistant?.conversations.find((c) => c.session_id === sid) ?? s.sessions[mid]?.find((c) => c.session_id === sid));
  const now = Date.now();

  // it opens again once no card waits, never by the room there is: that would fold and open it by turns
  const waitsHere = useStore((s) => aside !== null && s.interactions.some((ix) => sameCard(ix, aside) || atHome(ix, { mid, sid })));
  const cardWaits = waitsHere || decisions.some((decision) => decision.target.kind === "ask");
  useEffect(() => { if (aside && !cardWaits) setAside(null); }, [aside, cardWaits]);

  // the number of the latest click, the one that opens a list included: a card still being brought up for an earlier one is
  // left where it is
  const latest = useRef(0);
  const claim = () => {
    const mine = ++latest.current;
    return () => latest.current === mine;
  };
  useEffect(() => () => { latest.current++; }, []);

  const leadWorking = self !== undefined && activityOf(self) === "working";
  const working = workers.filter((agent) => agent.state === "working").length;
  const lead = {
    name: isMain || !self ? t("xiumi-theater.lead") : sessionTitle(self),
    line: workers.length ? t("xiumi-theater.lead_dispatch", { count: workers.length }) : t(leadWorking ? "xiumi-theater.lead_busy" : "xiumi-theater.lead_calm"),
    dispatching: leadWorking || workers.length > 0,
  };
  const go = (agent: TheaterAgent) => openAgent(agent.mid, agent.sid);
  const list = (kind: Listing, anchor: HTMLElement) => setMenu((now) => (now?.kind === kind && now.anchor === anchor ? null : { kind, anchor }));
  const makeRoom = (card: Interaction) => {
    if (!open) return Promise.resolve();
    setAside(card);
    return new Promise<void>((done) => window.setTimeout(done, FOLD_MS));
  };
  const fold = () => {
    setAside(null);
    if (!aside || collapsed) setTheaterCollapsed(!collapsed);
  };
  const visit = (decision: Scene["decisions"][number]) => void openTarget(decision.target, { mid, sid, asks, box: box.current, makeRoom, current: claim() });
  const decide = (anchor: HTMLElement) => (decisions.length === 1 ? visit(decisions[0]) : list("decisions", anchor));
  const decisionRows = (): MenuItem[] => decisions.map((decision) => ({
    key: decision.key, label: decision.title || t("xiumi-theater.waiting"), state: "needs_you", onSelect: () => visit(decision),
  }));
  const rowsOf = (kind: Listing): MenuItem[] => {
    switch (kind) {
      case "agents": return overflow.map(agentRow);
      case "queue": return queueRows(queue.slice(CHIPS));
      case "decisions": return decisionRows();
      case "everything":
        return [decisionRows(), workers.map(agentRow), standby.map(agentRow), queueRows(queue)].filter((rows) => rows.length)
          .flatMap((rows, nth) => rows.map((row, at) => ({ ...row, divider: nth > 0 && at === 0 })));
    }
  };
  // drawn from the scene as it is now, so that a list left open says what has changed since
  const items = menu ? rowsOf(menu.kind) : [];
  const empty = menu !== null && !items.length;
  useEffect(() => { if (empty) setMenu(null); }, [empty]);
  const lists = (kind: Listing) => ({ "aria-haspopup": "menu", "aria-expanded": menu?.kind === kind } as const);
  const spare = workers.length - DESKS.length;
  const nothing = !workers.length && !standby.length && !queue.length && !decisions.length;

  return (
    <section ref={box} className="xth-room" data-testid="xiumi-theater" aria-label={t("xiumi-theater.title")} onClickCapture={claim}>
      <div className="xth" data-open={open || undefined} data-busy={lead.dispatching || undefined}
        style={{ "--xth-width": width ? `${width}px` : "100%" } as CSSProperties}>
        {staged && !narrow && width !== undefined && (
          <Stage lead={lead} desks={desks} standby={standby[0]} still={still || !open} now={now} onOpen={go}>
            <div className="xth-queue">
              {queue.length > 0 ? (
                <>
                  <span className="xth-queue-title">{t("xiumi-theater.queue")}<b>{queue.length}</b></span>
                  {queue.slice(0, CHIPS).map((work) => (
                    <button key={work.key} type="button" className="xth-chip" title={`${work.title}\n${reasonWord(work)}`} onClick={() => openTask(work.id, work.manager)}>
                      <i aria-hidden /><span>{work.title}</span><em>{reasonWord(work)}</em>
                    </button>
                  ))}
                  {queue.length > CHIPS && (
                    <button type="button" className="xth-chip xth-more" {...lists("queue")} aria-label={t("xiumi-theater.more_queue", { count: queue.length - CHIPS })}
                      onClick={(e) => list("queue", e.currentTarget)}>+{queue.length - CHIPS}</button>
                  )}
                </>
              ) : !decisions.length && <span className="xth-quiet">{t(workers.length ? "xiumi-theater.queue_empty" : "xiumi-theater.quiet")}</span>}
              {decisions.length > 0 && (
                <button type="button" className="xth-cta" {...(decisions.length > 1 && lists("decisions"))} onClick={(e) => decide(e.currentTarget)}>
                  {t("xiumi-theater.decide", { count: decisions.length })}<Icon name="arrowRight" size={13} stroke={2} />
                </button>
              )}
            </div>
          </Stage>
        )}
        <div className="xth-bar">
          <i className="xth-live" aria-hidden />
          <h3>{t("xiumi-theater.title")}</h3>
          <div className="xth-sum">
            <span data-sum="working" title={t("xiumi-theater.working")}><i aria-hidden /><b>{working}</b><span>{t("xiumi-theater.working")}</span></span>
            {decisions.length > 0 && (
              <button type="button" data-sum="waiting" title={t("xiumi-theater.waiting")} {...(decisions.length > 1 && lists("decisions"))} onClick={(e) => decide(e.currentTarget)}>
                <i aria-hidden /><b>{decisions.length}</b><span>{t("xiumi-theater.waiting")}</span>
              </button>
            )}
            {standby.length > 0 && <span data-sum="standby" title={t("xiumi-theater.standby")}><i aria-hidden /><b>{standby.length}</b><span>{t("xiumi-theater.standby")}</span></span>}
            {!open && queue.length > 0 && <span data-sum="queue" title={t("xiumi-theater.queue")}><i aria-hidden /><b>{queue.length}</b><span>{t("xiumi-theater.queue")}</span></span>}
          </div>
          {spare > 0 && !narrow && (
            <button type="button" className="xth-pill" data-testid="xiumi-theater-overflow" {...lists("agents")} aria-label={t("xiumi-theater.more_agents", { count: spare })}
              onClick={(e) => list("agents", e.currentTarget)}>+{spare}</button>
          )}
          {narrow ? !nothing && (
            <button type="button" className="xth-pill xth-fold" {...lists("everything")} aria-label={t("xiumi-theater.list_label")} onClick={(e) => list("everything", e.currentTarget)}>
              <span>{t("xiumi-theater.list")}</span><Icon name="chevron" size={13} />
            </button>
          ) : (
            <button type="button" className="xth-pill xth-fold" aria-expanded={open} onClick={fold}>
              <span>{t(open ? "xiumi-theater.collapse" : "xiumi-theater.expand")}</span><Icon name="chevron" size={13} />
            </button>
          )}
        </div>
      </div>
      {menu && !empty && <Menu items={items} anchor={menu.anchor} width={300} maxHeight={360} onClose={() => setMenu(null)} />}
    </section>
  );
}

/** A theater that fails is gone; the chat under it stays. */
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

export const XiumiTheater = memo(function XiumiTheater({ mid, sid, asks }: TheaterProps) {
  return <TheaterBoundary key={`${mid}/${sid}`}><Theater mid={mid} sid={sid} asks={asks} /></TheaterBoundary>;
}, sameTheater);
