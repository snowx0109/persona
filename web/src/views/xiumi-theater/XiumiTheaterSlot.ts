import { memo } from "react";
import { whenFirstMessages } from "../../lib/first-screen-gate";
import { lazyPage } from "../../lib/lazy-page";
import type { Interaction } from "../../lib/types";

export interface TheaterProps {
  mid: string;
  sid: string;
  /** The cards the chat hands its own task tray. */
  asks: readonly Interaction[];
}

/** The same conversation with the same cards, whichever list holds them. */
export const sameTheater = (a: TheaterProps, b: TheaterProps) =>
  a.mid === b.mid && a.sid === b.sid && a.asks.length === b.asks.length && a.asks.every((ask, at) => ask === b.asks[at]);

/** The dispatch theater (XiumiTheater.tsx), once the first messages are in. Without its chunk the chat goes on with none.
 *  Kept from the chat's own renders, of which a streaming reply makes dozens a second. */
export const XiumiTheaterSlot = memo(lazyPage<TheaterProps>(
  () => new Promise<void>((go) => whenFirstMessages(go)).then(() => import("./XiumiTheater")).then((m) => m.XiumiTheater, () => () => null),
  { listed: false },
), sameTheater);
