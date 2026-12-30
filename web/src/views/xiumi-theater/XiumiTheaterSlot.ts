import type { Interaction } from "../../lib/types";
import { lateSlot } from "../xiumi/late-slot";

export interface TheaterProps {
  mid: string;
  sid: string;
  /** The cards the chat hands its own task tray. */
  asks: readonly Interaction[];
  /** The direction's own name, where the conversation is one's. */
  directionName?: string;
}

/** The dispatch theater (XiumiTheater.tsx). It keeps itself from the chat's own renders; this part of it is on the first
 *  screen and holds nothing else. */
export const XiumiTheaterSlot = lateSlot<TheaterProps>(() => import("./XiumiTheater").then((m) => m.XiumiTheater));
