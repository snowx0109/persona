import { whenFirstMessages } from "../../lib/first-screen-gate";
import { lazyPage } from "../../lib/lazy-page";

/** The pets (XiumiPet.tsx), once the first messages are in. Without their chunk the page goes on with none. */
export const XiumiPetSlot = lazyPage(
  () => new Promise<void>((go) => whenFirstMessages(go)).then(() => import("./XiumiPet")).then((m) => m.XiumiPet, () => () => null),
  { listed: false },
);
