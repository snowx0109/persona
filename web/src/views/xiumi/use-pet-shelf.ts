import { useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { PET, type PetRange } from "./pet-play";

/** The narrowest page, in px, whose header has room for a pet beside its buttons. */
export const PET_MIN_PAGE = 640;
/** The narrowest header, in px, it sits on: a side pane's needs all its room for its own buttons. */
export const PET_MIN_SHELF = 480;
/** How a header is marked while pets are on it. "roam": they have the free space between the title and the buttons;
 *  "corner": that is too narrow, and xiumi-pet.css keeps the header's end free for one. */
export const SHELF_ATTR = "data-pet-shelf";
/** The narrowest free space, in px, a pet walks about in. */
export const ROAM_MIN = 160;

const EDGE = 2; // px a border or a rounded size may put between the header and the page's edge
const WATCHED: MutationObserverInit = { childList: true, subtree: true, attributes: true, attributeFilter: ["inert", "hidden"] };
const CLEAR = 10; // px kept free between the pets and what is beside them
const CORNER = 12; // px from the page's edge to the pet in the corner
const CORNER_TAKES = 56; // px at least that the header's end gives up for the corner
const CONTENT: MutationObserverInit = { childList: true, subtree: true, characterData: true, attributes: true };
const SOLID = "a, button, input, select, textarea, img, svg, canvas, video, [role]";
const TALLEST = 72; // px; a taller header is a page's title block, which scrolls with it

/** The header along the top of `page` that reaches its right edge, whichever pane it belongs to. A page whose content
 *  scrolls under that corner (Settings) has none, so nothing there is ever under a pet. */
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

/** The widest stretch of `header` with no text, picture or control in it, less what is kept clear; the rightmost of equals. */
export function freeSpace(header: HTMLElement): { left: number; right: number } {
  const bar = header.getBoundingClientRect();
  const taken: [number, number][] = [];
  const take = (box: DOMRect, within: Element | null) => {
    let { left, right } = box;
    // text cut short is measured at its full length: only what its boxes let through is there
    for (let el = within; el && el !== header; el = el.parentElement) {
      const outer = el.getBoundingClientRect();
      if (!outer.width) continue; // `display: contents`
      left = Math.max(left, outer.left);
      right = Math.min(right, outer.right);
    }
    if (right - left > 2 && box.height > 0 && box.top < bar.bottom && box.bottom > bar.top) taken.push([left, right]);
  };
  const walker = document.createTreeWalker(header, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof Element) {
      if (node.matches(SOLID)) take(node.getBoundingClientRect(), null);
    } else if (node.nodeValue?.trim()) {
      range.selectNodeContents(node);
      for (const box of range.getClientRects()) take(box, node.parentElement);
    }
  }
  let best = { left: bar.left, right: bar.left };
  let from = bar.left;
  taken.push([bar.right, bar.right]);
  taken.sort((a, b) => a[0] - b[0]);
  for (const [left, right] of taken) {
    if (left - from >= best.right - best.left) best = { left: from, right: left };
    from = Math.max(from, right);
  }
  return { left: best.left + CLEAR, right: best.right - CLEAR };
}

export interface PetShelf {
  height: number;
  range: PetRange;
}

/** Keeps the page's shelf found and marked, and the room on it measured, as pages, panes, titles and sizes change.
 *  `probe` goes on a child of the page. */
export function usePetShelf() {
  const probe = useRef<HTMLSpanElement>(null);
  const [shelf, setShelf] = useState<PetShelf | null>(null);
  useLayoutEffect(() => {
    const page = probe.current?.parentElement;
    if (!page || typeof ResizeObserver === "undefined") return;
    let header: HTMLElement | null = null;
    let frame = 0;
    let roomy = true;
    let tight = 0; // the header's width at which giving its end back still left too little room
    const mark = (header: HTMLElement, as: "roam" | "corner") => header.setAttribute(SHELF_ATTR, as);
    /** The free space if a pet can walk about in it, with the header marked for what it is. */
    const roam = (header: HTMLElement, width: number) => {
      const cornered = header.getAttribute(SHELF_ATTR) !== "roam";
      let free = freeSpace(header);
      if (cornered) {
        if (width === tight || free.right - free.left + CORNER_TAKES < ROAM_MIN) return null;
        // the end it kept for the corner is part of the room: measured again without it, before anything is painted
        mark(header, "roam");
        free = freeSpace(header);
      }
      if (free.right - free.left >= ROAM_MIN) return free;
      if (cornered) tight = width;
      mark(header, "corner");
      return null;
    };
    const measure = (header: HTMLElement): PetShelf => {
      const at = page.getBoundingClientRect();
      const { width, height } = header.getBoundingClientRect();
      const free = roam(header, width);
      const right = at.width - CORNER;
      return {
        height,
        range: free
          ? { left: Math.ceil(free.left - at.left), right: Math.floor(free.right - at.left), roams: true }
          : { left: right - PET, right, roams: false },
      };
    };
    // The header and what is directly in it: a button whose label unfolds changes no node. Each is observed once, as
    // observing it again reports its size again; its border box, which making room for the corner does not change.
    const watched = new Set<Element>();
    const watch = (header: HTMLElement | null) => {
      const parts = new Set<Element>(header ? [header, ...header.children] : []);
      for (const el of watched) if (!parts.has(el)) { sizes.unobserve(el); watched.delete(el); }
      for (const el of parts) if (!watched.has(el)) { sizes.observe(el, { box: "border-box" }); watched.add(el); }
    };
    const find = () => {
      frame = 0;
      const next = findShelf(page);
      roomy = page.getBoundingClientRect().width >= PET_MIN_PAGE;
      if (next !== header) {
        header?.removeAttribute(SHELF_ATTR);
        content.disconnect();
        header = next;
        tight = 0;
        if (header) {
          mark(header, "corner");
          content.observe(header, CONTENT);
        }
      }
      watch(header);
      const found = header && measure(header);
      setShelf((was) => (same(was, found) ? was : found));
    };
    // Sizes are told after a frame's layout and before its paint: the pets are out of a button's way in the same frame.
    const now = () => {
      cancelAnimationFrame(frame);
      flushSync(find);
    };
    const later = () => {
      frame ||= requestAnimationFrame(now);
    };
    // a pane opened or closed beside the shelf changes the shelf's own width
    const sizes = new ResizeObserver(now);
    // what is in the header: a title renamed, a button that comes or goes
    const content = new MutationObserver(later);
    // A reply being written changes nodes all the time: nothing is measured for it while the shelf is in the page, nor on
    // a page too narrow for one (its size says when that ends). What is shown or put behind is an attribute's change.
    const nodes = new MutationObserver((changes) => {
      if (roomy && (!header?.isConnected || changes.some((c) => c.type === "attributes"))) later();
    });
    find();
    sizes.observe(page);
    nodes.observe(page, WATCHED);
    return () => {
      cancelAnimationFrame(frame);
      header?.removeAttribute(SHELF_ATTR);
      content.disconnect();
      sizes.disconnect();
      nodes.disconnect();
    };
  }, []);
  return { probe, shelf };
}

const same = (a: PetShelf | null, b: PetShelf | null) =>
  a === b || (a !== null && b !== null && a.height === b.height && a.range.left === b.range.left && a.range.right === b.range.right && a.range.roams === b.range.roams);
