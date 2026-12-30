// @vitest-environment jsdom
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { roomFor, useRoom, useStrip } from "./room";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("roomFor", () => {
  it.each([[1180, 1440], [1020, 1280], [960, 1100], [1660, 1920]])("has the column beside a chat of %i in a window of %i", (chat, width) => {
    expect(roomFor(chat, width)).toBe("beside");
  });

  it.each([[390, 390], [590, 1440], [959, 1440], [1000, 1024]])("gives way to the strip in a chat of %i in a window of %i", (chat, width) => {
    expect(roomFor(chat, width)).toBe("strip");
  });
});

describe("beside a call", () => {
  const STRIP = 30;
  let page: HTMLDivElement;
  let chat: HTMLElement;
  let side: HTMLElement;
  let root: Root;
  let size: { w: number; h: number };
  let watching: (() => void)[];
  let drawn: string[];

  /** The chat gives the strip some of its height, as in ChatView. */
  const chatHeight = () => size.h - (page.children.length > 1 ? STRIP : 0);
  /** A portrait as wide as it is at the chat's height, between 30% and 40% of the chat (voice/avatar-layout.ts). */
  const callWidth = () => (side.childElementCount ? Math.round(Math.min(size.w * 0.4, Math.max(size.w * 0.3, (chatHeight() - 24) * 0.5625))) + 12 : 0);

  function Theater() {
    const box = useRef<HTMLElement>(null);
    const room = useRoom(box);
    useStrip(box, room === "strip");
    if (room && drawn[drawn.length - 1] !== room) drawn.push(room);
    return <section ref={box} />;
  }
  /** What the browser does after each layout; whoever watches a size hears of it, as often as the theater asks for. */
  const settle = () => { for (let round = 0; round < 12; round++) act(() => watching.forEach((look) => look())); };
  const call = async (on: boolean) => {
    await act(async () => side.replaceChildren(...(on ? [document.createElement("div")] : [])));
    settle();
  };

  beforeEach(() => {
    [watching, drawn, size] = [[], [], { w: 1428, h: 900 }];
    page = document.createElement("div");
    page.innerHTML = "<div data-chat-call><div data-chat-stage-side></div><div></div></div>";
    document.body.append(page);
    chat = page.querySelector<HTMLElement>("[data-chat-call]")!;
    side = page.querySelector<HTMLElement>("[data-chat-stage-side]")!;
    vi.stubGlobal("innerWidth", 1720);
    vi.stubGlobal("ResizeObserver", class {
      constructor(look: () => void) { watching.push(look); }
      observe() {}
      disconnect() {}
    });
    vi.spyOn(chat, "clientWidth", "get").mockImplementation(() => size.w);
    vi.spyOn(side, "offsetWidth", "get").mockImplementation(callWidth);
    root = createRoot(chat.lastElementChild!);
  });
  afterEach(() => {
    act(() => root.unmount());
    page.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("keeps to the strip at every height, though the strip itself makes the call's column narrower", async () => {
    act(() => root.render(<Theater />));
    await call(true);
    let both = 0;
    for (size.h = 780; size.h <= 980; size.h++) {
      settle();
      drawn = drawn.slice(-1);
      settle();
      expect([size.h, drawn]).toEqual([size.h, ["strip"]]);
      // the heights at which the room left over says one thing with the strip and another without it
      const left = (strip: number) => size.w - Math.min(size.w * 0.4, Math.max(size.w * 0.3, (size.h - strip - 24) * 0.5625)) - 12;
      if (left(0) < 960 !== left(STRIP) < 960) both++;
    }
    expect(both).toBeGreaterThan(20);
  });

  it("takes the strip as the call's column comes, and its own column again once that is gone", async () => {
    act(() => root.render(<Theater />));
    await call(true);
    await call(false);
    expect(drawn).toEqual(["beside", "strip", "beside"]);
    expect(page.children).toHaveLength(1);
  });
});
