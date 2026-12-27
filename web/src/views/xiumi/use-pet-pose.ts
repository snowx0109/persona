import { useLayoutEffect, useRef, useState } from "react";
import { useScopedCounts } from "../../lib/current-assistant";
import { activityOf, backgroundWaiting } from "../../lib/format";
import { useStore } from "../../lib/store";
import type { Session } from "../../lib/types";
import { petPose, STRETCH_MS, stretchesAfter, type PetPose } from "../../lib/xiumi-pet";
import { useMainWaiting } from "../assistant/use-main-waiting";

/** The pose for a main chat that is `working`, or stopped and `asks`; `needsYou` counts everything that waits. */
export function usePose(working: boolean, asks: boolean, needsYou: boolean): PetPose {
  const [stretching, setStretching] = useState(false);
  const was = useRef(working);
  // before the paint, so the sleeping cat never flashes between the last word and the stretch
  useLayoutEffect(() => {
    const stretch = stretchesAfter(was.current, working, asks);
    was.current = working;
    setStretching(stretch);
    if (!stretch) return;
    const timer = window.setTimeout(() => setStretching(false), STRETCH_MS);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `asks` is read as the turn stops; a later one waits for the stretch
  }, [working]);
  return petPose({ working, needsYou, stretching });
}

/** The main chat as the sidebar's row reads it, and what waits for the user in it and in the Agents list. */
export function usePetPose(): PetPose {
  const main = useStore((s): Session | undefined => {
    const id = s.assistant?.main;
    return id ? s.assistant?.conversations.find((c) => c.session_id === id) : undefined;
  });
  const waiting = useMainWaiting(main).count;
  const agents = useScopedCounts().badge;
  const activity = main && activityOf(main);
  // a reply that is out and only waits on background work is not being written
  const working = activity === "working" && !backgroundWaiting(main!);
  const asks = activity === "needs_you";
  return usePose(working, asks, asks || waiting + agents > 0);
}
