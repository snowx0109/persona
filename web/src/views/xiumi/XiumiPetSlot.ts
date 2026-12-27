import { whenFirstMessages } from "../../lib/first-screen-gate";
import { lazyPage } from "../../lib/lazy-page";

/** The pet cat (XiumiPet.tsx), once the first messages are in. Without its chunk the page goes on with no cat. */
export const XiumiPetSlot = lazyPage(
  () => new Promise<void>((go) => whenFirstMessages(go)).then(() => import("./XiumiPet")).then((m) => m.XiumiPet, () => () => null),
  { listed: false },
);
