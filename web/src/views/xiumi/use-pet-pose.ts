import { useLayoutEffect, useRef, useState } from "react";
import { useScopedCounts } from "../../lib/current-assistant";
import { activityOf, backgroundWaiting, stateOf } from "../../lib/format";
import { useStore } from "../../lib/store";
import type { Session } from "../../lib/types";
import { petPose, STRETCH_MS, stretchesAfter, type PetPose, type PetTurn } from "../../lib/xiumi-pet";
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

function usePose(turn: PetTurn, needsYou: boolean): PetPose {
  const [stretching, setStretching] = useState(false);
  const was = useRef(turn);
  // before the paint, so the sleeping cat never flashes between the last word and the stretch
  useLayoutEffect(() => {
    const stretch = stretchesAfter(was.current, turn);
    was.current = turn;
    setStretching(stretch);
    if (!stretch) return;
    const timer = window.setTimeout(() => setStretching(false), STRETCH_MS);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- how the turn ended is read as it stops; what comes later waits for the stretch
  }, [turn.chat, turn.working]);
  return petPose({ working: turn.working, needsYou, stretching });
}

/** The main chat as the sidebar's row reads it, and what waits for the user in it and in the Agents list. */
export function usePetPose(): PetPose {
  const main = useStore((s): Session | undefined => {
    const id = s.assistant?.main;
    return id ? s.assistant?.conversations.find((c) => c.session_id === id) : undefined;
  });
  const waiting = useMainWaiting(main).count;
  const agents = useScopedCounts().badge;
  const asks = main !== undefined && activityOf(main) === "needs_you";
  return usePose(petTurn(main), asks || waiting + agents > 0);
}
