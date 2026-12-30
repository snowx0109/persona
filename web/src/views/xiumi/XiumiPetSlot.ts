import { lateSlot } from "./late-slot";

/** The pets on the page's header (XiumiPet.tsx). */
export const XiumiPetSlot = lateSlot(() => import("./XiumiPet").then((m) => m.XiumiPet));
