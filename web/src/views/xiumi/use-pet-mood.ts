import { useLayoutEffect, useRef, useState } from "react";
import { useScopedCounts } from "../../lib/current-assistant";
import { activityOf, backgroundWaiting, stateOf } from "../../lib/format";
import { useStore } from "../../lib/store";
import type { Session } from "../../lib/types";
import { LOOK_MS, petMood, SETTLE_MS, STRETCH_MS, stretchesAfter, type PetMood, type PetTurn } from "../../lib/xiumi-pet";
import { useMainWaiting } from "../assistant/use-main-waiting";

/** The main chat's turn as its row says it. */
export function petTurn(main: Session | undefined): PetTurn {
  if (!main) return { chat: undefined, working: false, replied: false };
  const activity = activityOf(main);
  // a reply that is out and only waits on background work is not being written
  const background = activity === "working" && backgroundWaiting(main);
  return {
    chat: main.session_id,
    working: activity === "working" && !background,
    replied: (background || activity === "idle" || activity === "unread") && stateOf(main) !== "error" && main.turn_error_kind !== "stopped",
  };
}

/** The stretch after a reply that just finished. */
function useStretch(turn: PetTurn): boolean {
  const [stretching, setStretching] = useState(false);
  const was = useRef(turn);
  // before the paint, so nothing else flashes between the last word and the stretch
  useLayoutEffect(() => {
    const stretch = stretchesAfter(was.current, turn);
    was.current = turn;
    setStretching(stretch);
    if (!stretch) return;
    const timer = window.setTimeout(() => setStretching(false), STRETCH_MS);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- how the turn ended is read as it stops; what comes later waits for the stretch
  }, [turn.chat, turn.working]);
  return stretching;
}

/** Whether something new waits that the user has not been looked at for. `held` keeps the look for later. */
function useLook(waiting: number, held: boolean): boolean {
  const [look, setLook] = useState(0); // which look is due; each new thing starts its own
  const was = useRef(waiting);
  const since = useRef(performance.now());
  useLayoutEffect(() => {
    const more = waiting > was.current;
    was.current = waiting;
    if (waiting === 0) setLook(0);
    else if (more && performance.now() - since.current >= SETTLE_MS) setLook((n) => n + 1);
  }, [waiting]);
  useLayoutEffect(() => {
    if (!look || held) return;
    const timer = window.setTimeout(() => setLook(0), LOOK_MS);
    return () => window.clearTimeout(timer);
  }, [look, held]);
  return look > 0;
}

/** `value`, `ms` later. */
export function useLate<T>(value: T, ms: number): T {
  const [late, setLate] = useState(value);
  useLayoutEffect(() => {
    if (!ms) {
      setLate(value);
      return;
    }
    const timer = window.setTimeout(() => setLate(value), ms);
    return () => window.clearTimeout(timer);
  }, [value, ms]);
  return ms ? late : value;
}

/** The main chat as the sidebar's row reads it, and what waits for the user in it and in the Agents list. While the page
 *  is `hidden` nobody is looked at. */
export function usePetMood(hidden: boolean): { mood: PetMood; waiting: boolean } {
  const main = useStore((s): Session | undefined => {
    const id = s.assistant?.main;
    return id ? s.assistant?.conversations.find((c) => c.session_id === id) : undefined;
  });
  const own = useMainWaiting(main).count;
  const agents = useScopedCounts().badge;
  const asks = main !== undefined && activityOf(main) === "needs_you";
  const turn = petTurn(main);
  const stretching = useStretch(turn);
  // the chat's own state can say it asks before the question itself is here
  const waiting = Math.max(own, asks ? 1 : 0) + agents;
  const looking = useLook(waiting, turn.working || stretching || hidden);
  return { mood: petMood({ working: turn.working, looking, stretching }), waiting: waiting > 0 };
}
