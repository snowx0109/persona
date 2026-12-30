import { useLayoutEffect, useState, type RefObject } from "react";

/** The stage, in the units its drawing is laid out in: the loft's picture with a little cut off above and below. */
export const STAGE = { width: 1190, height: 500 } as const;
/** Below this width the name plates no longer fit beside each other. */
const NARROWEST = 680;
/** How much of the window's height the stage may take: the chat below keeps the rest. */
const HEIGHT_SHARE = 0.46;
const SIDE_ROOM = 24;

/** The stage's width in px for the room it has, 0 where there is too little for it. */
export function stageWidth(room: number, viewportHeight: number): number {
  const width = Math.floor(Math.min(room - SIDE_ROOM, STAGE.width, viewportHeight * HEIGHT_SHARE * (STAGE.width / STAGE.height)));
  return width < NARROWEST ? 0 : width;
}

/** The stage's width inside `box`; undefined until it is measured. */
export function useStageWidth(box: RefObject<HTMLElement | null>): number | undefined {
  const [width, setWidth] = useState<number>();
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    // a chat that is hidden has no width: it keeps what it had
    const measure = () => {
      if (el.clientWidth) setWidth(stageWidth(el.clientWidth, window.innerHeight));
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(el);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [box]);
  return width;
}
