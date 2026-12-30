import { describe, expect, it } from "vitest";
import { roomFor } from "./room";

describe("roomFor", () => {
  it.each([[1180, 1440], [1020, 1280], [960, 1100], [1660, 1920]])("has the column beside a chat of %i in a window of %i", (chat, width) => {
    expect(roomFor(chat, width)).toBe("beside");
  });

  it.each([[390, 390], [590, 1440], [959, 1440], [1000, 1024]])("gives way to the strip in a chat of %i in a window of %i", (chat, width) => {
    expect(roomFor(chat, width)).toBe("strip");
  });
});
