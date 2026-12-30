import { useEffect, useMemo, useState } from "react";
import { assistantEntries } from "../../lib/assistant-entries";
import { answeredLookup, answeredSessions } from "../../lib/answered-lookup";
import { isBackgroundSupervisorInteraction } from "../../lib/background-supervisor";
import { withTrayFinished, withTrayRunning } from "../../lib/conversation-tray";
import { taskDecisionCards } from "../../lib/decision-pager";
import { useFeed, type FeedItem } from "../../lib/feed";
import { needsAnswer } from "../../lib/format";
import { sameManager, useShownManager } from "../../lib/manager-choice";
import { assistantSessionRows, taskSessionLookup, useStore } from "../../lib/store";
import { useStoreRows } from "../../lib/store-rows";
import { supervisorHeld } from "../../lib/supervisor-held";
import type { TaskCardMetadata } from "../../lib/task-cards";
import { useRestoredTodos } from "../../lib/todo-restore";
import type { Interaction } from "../../lib/types";
import { useUILab } from "../../lib/ui-lab-preferences";
import { sceneOf } from "./scene";
import type { Scene } from "./types";

const NO_FEED: FeedItem[] = [];
const NO_CARDS: TaskCardMetadata[] = [];
const MINUTE = 60_000;

/** The scene of the conversation `mid`/`sid`, read as its task tray reads the same stores
 *  (views/assistant/Tasks.tsx AssistantActionBar), so that the two never disagree. */
export function useScene(mid: string, sid: string): Scene {
  const shown = useShownManager();
  const plans = useFeed((s) => s.plans);
  const feed = useFeed((s) => s.feeds[sid] ?? NO_FEED);
  const cards = useFeed((s) => s.taskCards[sid] ?? NO_CARDS);
  const deferred = useFeed((s) => s.later);
  const tray = useFeed((s) => s.trays[sid]);
  const todos = useStore((s) => s.todos);
  const sessionRows = useStoreRows(assistantSessionRows);
  const sessions = useStore((s) => s.sessions);
  const sessionSummaries = useStore((s) => s.sessionSummaries);
  const agentSummaries = useStore((s) => s.agentSummaries);
  const taskRows = useStore((s) => s.taskRows);
  const interactions = useStore((s) => s.interactions);
  const answered = useStore((s) => s.answered);
  const assistant = useStore((s) => s.assistant);
  const [restored] = useRestoredTodos();
  const excludeDirectionTasks = useUILab("main_tray_exclude_directions", shown);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), MINUTE);
    return () => window.clearInterval(timer);
  }, []);

  const main = assistant?.main;
  const isMain = main === sid;
  const backgroundSupervisor = assistant?.background_supervisor;
  const lookup = useMemo(() => answeredLookup(taskSessionLookup({ sessions, sessionSummaries, agentSummaries, taskRows }), interactions, answered),
    [sessions, sessionSummaries, agentSummaries, taskRows, interactions, answered]);
  const rows = useMemo(() => answeredSessions(sessionRows, interactions, answered), [sessionRows, interactions, answered]);
  const entries = useMemo(() => {
    const own = assistantEntries({
      conversation: sid, conversationMachine: mid, main, backgroundSupervisor, manager: shown, todos, sessions: rows, interactions,
      plans, feed, cards, deferred, lookup, restored, excludeDirectionTasks, now,
    });
    return withTrayFinished(withTrayRunning(own, tray).entries, tray).entries;
  }, [sid, mid, main, backgroundSupervisor, shown, todos, rows, interactions, plans, feed, cards, deferred, lookup, restored, excludeDirectionTasks, now, tray]);
  // the cards over this conversation's own composer, without those another conversation took over
  const ownAsks = useMemo(() => {
    const mine = interactions.filter((ix: Interaction) => needsAnswer(ix) && !supervisorHeld(ix) && (!shown || sameManager(ix.manager, shown)) && (
      (ix.machine_id === mid && (ix.session_id === sid || ix.folded_side === sid)) ||
      ((ix.folded_under_machine_id || ix.machine_id) === mid && ix.folded_under === sid) ||
      (isMain && isBackgroundSupervisorInteraction(assistant, ix, shown))));
    if (!mine.length) return mine;
    const routed = new Set(taskDecisionCards({
      conversation: sid, conversationMachine: mid, main, manager: shown, todos, interactions, lookup, feed, plans, cards, includeHandoffs: true,
    }).filter((card) => card.handedOff).map((card) => card.interaction));
    return mine.filter((ix) => !routed.has(ix));
  }, [interactions, shown, mid, sid, isMain, assistant, main, todos, lookup, feed, plans, cards]);
  return useMemo(() => sceneOf({ conversation: sid, isMain, entries, ownAsks, deferred, todos, sessions: rows, lookup, plans, now }),
    [sid, isMain, entries, ownAsks, deferred, todos, rows, lookup, plans, now]);
}
