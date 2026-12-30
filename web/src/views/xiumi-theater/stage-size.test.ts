import { describe, expect, it } from "vitest";
import { STAGE, stageWidth } from "./stage-size";

describe("stageWidth", () => {
  it("never passes the drawing's own width", () => {
    expect(stageWidth(2000, 2000)).toBe(STAGE.width);
  });

  it("follows a narrower chat, with room at its sides", () => {
    expect(stageWidth(900, 2000)).toBe(876);
  });

  it("leaves the chat below more than half of a low window", () => {
    const width = stageWidth(2000, 900);
    expect((width * STAGE.height) / STAGE.width).toBeLessThanOrEqual(900 / 2);
  });

  it.each([[390, 844], [600, 900], [1200, 420]])("gives way to the strip in %i × %i", (room, height) => {
    expect(stageWidth(room, height)).toBe(0);
  });
});
