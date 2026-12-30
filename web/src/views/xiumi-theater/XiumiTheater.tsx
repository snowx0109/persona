// The dispatch theater over a direction's conversation and the main one: the conversation at the lead's desk, the Agents
// it sent out at theirs, and what waits for one of them or for the user. It only reads; every click goes where the task
// tray's own rows go.
import { Component, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { t } from "../../i18n";
import { activityOf, sessionTitle } from "../../lib/format";
import { openAgent, openTask } from "../../lib/handoff";
import { requestDirectWaiting } from "../../lib/direct-waiting";
import type { Session } from "../../lib/types";
import { useStore } from "../../lib/store";
import { useMedia } from "../../lib/viewport";
import { Menu, type MenuItem } from "../../ui/atoms";
import { Icon } from "../../ui/icons";
import { REDUCE } from "../../ui/stream/motion";
import { setTheaterCollapsed, useTheaterCollapsed } from "./collapsed";
import { assignDesks } from "./seats";
import { Stage } from "./Stage";
import { useStageWidth } from "./stage-size";
import type { DeskId, Scene, Target, TheaterAgent } from "./types";
import { useScene } from "./use-scene";
import { reasonWord, roleWord } from "./words";
import "./theater.css";

const CHIPS = 3;
const FOLD_MS = 400; // the fold's transition in theater.css, and a little more

function openTarget(target: Target, conversation: string, from: HTMLElement) {
  switch (target.kind) {
    case "agent":
      return openAgent(target.mid, target.sid);
    case "todo":
      return openTask(target.id, target.manager);
    case "tray":
      return requestDirectWaiting(conversation);
    case "card": {
      // the card is over this conversation's own composer
      const dock = document.querySelector<HTMLElement>("[data-chat-dock]") ?? from;
      return void import("../chat/Interactions").then(({ revealPendingCard }) => revealPendingCard(dock, target.ask.id, true), () => {});
    }
  }
}

const agentRow = (agent: TheaterAgent): MenuItem => ({
  key: agent.key, label: agent.job || agent.name, tip: agent.job || undefined,
  detail: [agent.name, roleWord(agent.role)].filter(Boolean).join(" · "),
  state: agent.state === "waiting" ? "needs_you" : agent.state === "working" ? "working" : "idle",
  onSelect: () => openAgent(agent.mid, agent.sid),
});

const queueRows = (queue: Scene["queue"]): MenuItem[] =>
  queue.map((work) => ({ key: work.key, label: work.title, detail: reasonWord(work), onSelect: () => openTask(work.id, work.manager) }));

/** The desk each worker had when the scene was last drawn, so that it stays there. */
function useDesks(workers: Scene["workers"]) {
  const before = useRef<ReadonlyMap<string, DeskId>>(new Map());
  const seating = useMemo(() => assignDesks(workers, before.current), [workers]);
  useEffect(() => {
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

function Theater({ mid, sid }: { mid: string; sid: string }) {
  const box = useRef<HTMLElement>(null);
  const width = useStageWidth(box);
  const collapsed = useTheaterCollapsed();
  const still = useMedia(REDUCE);
  const scene = useScene(mid, sid);
  const { workers, standby, queue, decisions } = scene;
  const { desks, overflow } = useDesks(workers);
  const isMain = useStore((s) => s.assistant?.main === sid);
  const self = useStore((s): Session | undefined => s.assistant?.conversations.find((c) => c.session_id === sid) ?? s.sessions[mid]?.find((c) => c.session_id === sid));
  const [menu, setMenu] = useState<{ anchor: HTMLElement; items: MenuItem[] } | null>(null);
  const now = Date.now();
  const narrow = width === 0;
  const open = !collapsed && !narrow;
  const staged = useFolding(open);

  const leadWorking = self !== undefined && activityOf(self) === "working";
  const working = workers.filter((agent) => agent.state === "working").length;
  const lead = {
    name: isMain || !self ? t("xiumi-theater.lead") : sessionTitle(self),
    line: workers.length ? t("xiumi-theater.lead_dispatch", { count: workers.length }) : t(leadWorking ? "xiumi-theater.lead_busy" : "xiumi-theater.lead_calm"),
    dispatching: leadWorking || workers.length > 0,
  };
  const go = (agent: TheaterAgent) => openAgent(agent.mid, agent.sid);
  const list = (anchor: HTMLElement, items: MenuItem[]) => setMenu((now) => (now?.anchor === anchor ? null : { anchor, items }));
  const decisionRows = (from: HTMLElement): MenuItem[] => decisions.map((decision) => ({
    key: decision.key, label: decision.title || t("xiumi-theater.waiting"), state: "needs_you", onSelect: () => openTarget(decision.target, sid, from),
  }));
  const decide = (anchor: HTMLElement) => {
    if (decisions.length === 1) openTarget(decisions[0].target, sid, anchor);
    else list(anchor, decisionRows(anchor));
  };
  const everything = (anchor: HTMLElement) => {
    const groups = [decisionRows(anchor), workers.map(agentRow), standby.map(agentRow), queueRows(queue)];
    list(anchor, groups.filter((rows) => rows.length).flatMap((rows, nth) => rows.map((row, at) => ({ ...row, divider: nth > 0 && at === 0 }))));
  };
  const nothing = !workers.length && !standby.length && !queue.length && !decisions.length;

  return (
    <section ref={box} className="xth-room" data-testid="xiumi-theater" aria-label={t("xiumi-theater.title")}>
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
                    <button type="button" className="xth-chip xth-more" aria-haspopup="menu" aria-label={t("xiumi-theater.more_queue", { count: queue.length - CHIPS })}
                      onClick={(e) => list(e.currentTarget, queueRows(queue.slice(CHIPS)))}>+{queue.length - CHIPS}</button>
                  )}
                </>
              ) : !decisions.length && <span className="xth-quiet">{t(workers.length ? "xiumi-theater.queue_empty" : "xiumi-theater.quiet")}</span>}
              {decisions.length > 0 && (
                <button type="button" className="xth-cta" aria-haspopup={decisions.length > 1 ? "menu" : undefined} onClick={(e) => decide(e.currentTarget)}>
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
              <button type="button" data-sum="waiting" title={t("xiumi-theater.waiting")} aria-haspopup={decisions.length > 1 ? "menu" : undefined} onClick={(e) => decide(e.currentTarget)}>
                <i aria-hidden /><b>{decisions.length}</b><span>{t("xiumi-theater.waiting")}</span>
              </button>
            )}
            {standby.length > 0 && <span data-sum="standby" title={t("xiumi-theater.standby")}><i aria-hidden /><b>{standby.length}</b><span>{t("xiumi-theater.standby")}</span></span>}
            {!open && queue.length > 0 && <span data-sum="queue" title={t("xiumi-theater.queue")}><i aria-hidden /><b>{queue.length}</b><span>{t("xiumi-theater.queue")}</span></span>}
          </div>
          {overflow.length > 0 && !narrow && (
            <button type="button" className="xth-pill" data-testid="xiumi-theater-overflow" aria-haspopup="menu" aria-label={t("xiumi-theater.more_agents", { count: overflow.length })}
              onClick={(e) => list(e.currentTarget, overflow.map(agentRow))}>+{overflow.length}</button>
          )}
          {narrow ? !nothing && (
            <button type="button" className="xth-pill xth-fold" aria-haspopup="menu" onClick={(e) => everything(e.currentTarget)}>
              <span>{t("xiumi-theater.list")}</span><Icon name="chevron" size={13} />
            </button>
          ) : (
            <button type="button" className="xth-pill xth-fold" aria-expanded={open} onClick={() => setTheaterCollapsed(!collapsed)}>
              <span>{t(open ? "xiumi-theater.collapse" : "xiumi-theater.expand")}</span><Icon name="chevron" size={13} />
            </button>
          )}
        </div>
      </div>
      {menu && <Menu items={menu.items} anchor={menu.anchor} width={300} maxHeight={360} onClose={() => setMenu(null)} />}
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

export function XiumiTheater({ mid, sid }: { mid: string; sid: string }) {
  return <TheaterBoundary key={`${mid}/${sid}`}><Theater mid={mid} sid={sid} /></TheaterBoundary>;
}
