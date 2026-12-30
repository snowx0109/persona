import type { ComponentType } from "react";
import { whenFirstMessages } from "../../lib/first-screen-gate";
import { lazyPage } from "../../lib/lazy-page";

/** What the page can do without: it loads once the first messages are in, and without its chunk there is none of it. */
export const lateSlot = <P extends object>(load: () => Promise<ComponentType<P>>) =>
  lazyPage<P>(() => new Promise<void>(whenFirstMessages).then(load).catch(() => () => null), { listed: false });
