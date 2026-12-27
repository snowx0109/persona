import { useLayoutEffect, useRef, useState } from "react";

/** The narrowest page, in px, whose header has room for the cat beside its buttons. */
export const PET_MIN_PAGE = 640;
/** How a header is marked while the cat sits on it: xiumi-pet.css keeps its end free. */
export const SHELF_ATTR = "data-pet-shelf";

const EDGE = 2; // px a border or a rounded size may put between the header and the page's edge
const TALLEST = 72; // px; a taller header is a page's title block, which scrolls with it

/** The header along the top of `page` that reaches its right edge, whichever pane it belongs to. A page whose content
 *  scrolls under that corner (Settings) has none, so nothing there is ever under the cat. */
export function findShelf(page: HTMLElement): HTMLElement | null {
  const at = page.getBoundingClientRect();
  if (at.width < PET_MIN_PAGE) return null;
  for (const header of page.querySelectorAll<HTMLElement>("header")) {
    const box = header.getBoundingClientRect();
    if (box.width > 0 && box.height > 0 && box.height <= TALLEST && Math.abs(box.top - at.top) <= EDGE && Math.abs(box.right - at.right) <= EDGE) return header;
  }
  return null;
}

/** Keeps the page's shelf found and marked as pages, panes and sizes change. `probe` goes on a child of the page. */
export function usePetShelf() {
  const probe = useRef<HTMLSpanElement>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const page = probe.current?.parentElement;
    if (!page || typeof ResizeObserver === "undefined") return;
    let shelf: HTMLElement | null = null;
    let frame = 0;
    const find = () => {
      frame = 0;
      const next = findShelf(page);
      if (next !== shelf) {
        if (shelf) {
          sizes.unobserve(shelf);
          shelf.removeAttribute(SHELF_ATTR);
        }
        shelf = next;
        if (shelf) {
          shelf.setAttribute(SHELF_ATTR, "");
          sizes.observe(shelf);
        }
      }
      setHeight(shelf ? shelf.getBoundingClientRect().height : 0);
    };
    const later = () => {
      frame ||= requestAnimationFrame(find);
    };
    // a pane opened or closed beside the shelf changes the shelf's own width
    const sizes = new ResizeObserver(later);
    // while the shelf is in the page nothing is measured, so a reply being written costs one check a batch
    const nodes = new MutationObserver(() => {
      if (!shelf?.isConnected) later();
    });
    find();
    sizes.observe(page);
    nodes.observe(page, { childList: true, subtree: true });
    return () => {
      cancelAnimationFrame(frame);
      sizes.disconnect();
      nodes.disconnect();
      shelf?.removeAttribute(SHELF_ATTR);
    };
  }, []);
  return { probe, height };
}
