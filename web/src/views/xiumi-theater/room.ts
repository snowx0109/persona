import { useLayoutEffect, useState, type RefObject } from "react";

/** `beside`: the loft has a column of its own next to the conversation. `strip`: there is one line for it over the chat. */
export type Room = "beside" | "strip";

/** The narrowest window, and the narrowest room for the conversation and the column together, in px, that have the column:
 *  the conversation keeps enough for its text (theater.css gives the column 19rem). */
const WINDOW = 1100;
const CHAT = 960;

export const roomFor = (chat: number, windowWidth: number): Room => (windowWidth >= WINDOW && chat >= CHAT ? "beside" : "strip");

/** The room beside the conversation `box` stands in; undefined until it is measured. Neither place the theater can take
 *  may change the answer, or it would go back and forth between them: its column is in the width that is measured, and
 *  what a call puts beside the chat counts by being there, not by its width. That follows the chat's height, which the
 *  strip takes some of. */
export function useRoom(box: RefObject<HTMLElement | null>): Room | undefined {
  const [room, setRoom] = useState<Room>();
  useLayoutEffect(() => {
    const chat = box.current?.closest<HTMLElement>("[data-chat-call]");
    if (!chat) return;
    const side = chat.querySelector<HTMLElement>(":scope > [data-chat-stage-side]"); // a call's own column (ChatView)
    // a chat that is hidden has no width: it keeps what it had
    const measure = () => {
      if (chat.clientWidth) setRoom(side?.childElementCount ? "strip" : roomFor(chat.clientWidth, window.innerWidth));
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(chat);
    const calls = typeof MutationObserver === "undefined" ? undefined : new MutationObserver(measure);
    if (side) calls?.observe(side, { childList: true });
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      calls?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [box]);
  return room;
}

/** A line of its own over the conversation `box` stands in, for as long as it is `wanted`. It is put into the page here:
 *  the chat's own code is on the first screen, and has no place kept for it. */
export function useStrip(box: RefObject<HTMLElement | null>, wanted: boolean): HTMLElement | null {
  const [strip, setStrip] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const chat = box.current?.closest("[data-chat-call]");
    if (!wanted || !chat) return;
    const line = document.createElement("div");
    chat.before(line);
    setStrip(line);
    return () => {
      line.remove();
      setStrip(null);
    };
  }, [box, wanted]);
  return strip;
}

/** An element's width in px, 0 until it is measured. */
export function useWidth(box: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(el);
    return () => observer?.disconnect();
  }, [box]);
  return width;
}
