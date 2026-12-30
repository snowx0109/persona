import { whenFirstMessages } from "../../lib/first-screen-gate";
import { lazyPage } from "../../lib/lazy-page";

/** The dispatch theater (XiumiTheater.tsx), once the first messages are in. Without its chunk the chat goes on with none. */
export const XiumiTheaterSlot = lazyPage(
  () => new Promise<void>((go) => whenFirstMessages(go)).then(() => import("./XiumiTheater")).then((m) => m.XiumiTheater, () => () => null),
  { listed: false },
);
