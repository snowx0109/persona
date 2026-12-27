import { useLayoutEffect, useRef, useState } from "react";

/** The narrowest page, in px, whose header has room for the cat beside its buttons. */
export const PET_MIN_PAGE = 640;
/** The narrowest header, in px, it sits on: a side pane's needs all its room for its own buttons. */
export const PET_MIN_SHELF = 480;
/** How a header is marked while the cat sits on it: xiumi-pet.css keeps its end free. */
export const SHELF_ATTR = "data-pet-shelf";

const EDGE = 2; // px a border or a rounded size may put between the header and the page's edge
const WATCHED: MutationObserverInit = { childList: true, subtree: true, attributes: true, attributeFilter: ["inert", "hidden"] };
const TALLEST = 72; // px; a taller header is a page's title block, which scrolls with it

/** The header along the top of `page` that reaches its right edge, whichever pane it belongs to. A page whose content
 *  scrolls under that corner (Settings) has none, so nothing there is ever under the cat. */
export function findShelf(page: HTMLElement): HTMLElement | null {
  const at = page.getBoundingClientRect();
  if (at.width < PET_MIN_PAGE) return null;
  // a page kept behind the one shown (a terminal's) keeps its size and is only invisible
  const seen = (header: HTMLElement) => getComputedStyle(header).visibility === "visible";
  for (const header of page.querySelectorAll<HTMLElement>("header")) {
    const box = header.getBoundingClientRect();
    if (box.width >= PET_MIN_SHELF && box.height > 0 && box.height <= TALLEST && Math.abs(box.top - at.top) <= EDGE && Math.abs(box.right - at.right) <= EDGE && seen(header)) return header;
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
    let roomy = true;
    const find = () => {
      frame = 0;
      const next = findShelf(page);
      roomy = page.getBoundingClientRect().width >= PET_MIN_PAGE;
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
    // A reply being written changes nodes all the time: nothing is measured for it while the shelf is in the page, nor on
    // a page too narrow for one (its size says when that ends). What is shown or put behind is an attribute's change.
    const nodes = new MutationObserver((changes) => {
      if (roomy && (!shelf?.isConnected || changes.some((c) => c.type === "attributes"))) later();
    });
    find();
    sizes.observe(page);
    nodes.observe(page, WATCHED);
    return () => {
      cancelAnimationFrame(frame);
      sizes.disconnect();
      nodes.disconnect();
      shelf?.removeAttribute(SHELF_ATTR);
    };
  }, []);
  return { probe, height };
}
