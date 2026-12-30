import { routeAt } from "../../lib/router";
import { tagEditsDone } from "./tag-edits";

/** The chat's row in the sidebar as it is drawn now, or the heading of the folded group it is in. */
function rowTarget(id: string): HTMLElement | null {
  const row = [...document.querySelectorAll<HTMLAnchorElement>("[data-sidebar-root] a[href]")].find((a) => {
    const to = routeAt(a.href);
    return to?.name === "persona" && to.sid === id;
  });
  if (!row?.closest("[inert]")) return row ?? null;
  return row.closest("[data-pinned-tag-group]")?.querySelector<HTMLElement>("[data-conv-heading] button") ?? null;
}

/** Closing the tag editor gives the focus to `anchor`, the menu's opener. Redrawn under another group, the row has a new
 *  opener and the focus would be lost to the page, so it goes to the row: at the close, or once the last write is in and
 *  drawn. A focus the user has moved since is left alone. */
export function keepRowFocus(id: string, key: string, anchor: HTMLElement) {
  const keep = () => {
    const active = document.activeElement;
    if (!anchor.isConnected && (!active || active === document.body)) rowTarget(id)?.focus({ preventScroll: true });
  };
  keep();
  void tagEditsDone(key).then(() => requestAnimationFrame(() => requestAnimationFrame(keep)));
}
