import { describe, expect, it } from "vitest";
import { displayLines, type DisplayLinesOptions, type FeedItem } from "./feed";
import { chatLines } from "./turns";
import type { Item } from "./types";

// Cards without `after_item_id` stay at the time they happened, so the newest message and its reply end the timeline.
// A hub that counts cards (`causal_seq`) and one that does not must read the same.
const at = (clock: string) => `2026-01-05T${clock}:00Z`;
const item = (id: string, seq: number, role: "user" | "assistant", clock: string): Item =>
  ({ id, seq, role, kind: "text", text: id, ts: at(clock), causal_seq: seq, causal_epoch: 1 });
const asked = item("u1", 1, "user", "09:00");
const answered = item("a1", 2, "assistant", "09:01");
const askedAgain = item("u2", 3, "user", "15:39");
const answeredAgain = item("a2", 4, "assistant", "15:40");

const card = (id: string, kind: FeedItem["kind"], clock: string, seq: number, counted: boolean, body: object): FeedItem =>
  ({ id, conversation: "c", kind, ref: id, at: at(clock), body, ...(counted ? { causal_seq: seq, causal_epoch: 1 } : {}) }) as FeedItem;
const cards = (counted: boolean): FeedItem[] => [
  card("picture", "view", "12:00", 11, counted, { title: "p" }),
  card("dispatch", "task", "12:10", 12, counted, { title: "t" }),
  card("report-a", "routed", "13:16", 13, counted, { text: "r" }),
  card("report-b", "notice", "13:54", 14, counted, { text: "n" }),
];

const order = (items: Item[], feed: FeedItem[], options: DisplayLinesOptions): string[] =>
  displayLines(chatLines(items), feed, undefined, { items, conversation: "c", hasMore: false, ...options })
    .flatMap((row) => {
      if (row.kind === "day") return [];
      if (row.kind === "feed") return [row.item.id];
      return row.kind === "chat" && row.line.kind === "segment" ? [row.line.seg.user?.id ?? row.id] : [row.id];
    });
const byTime = ["u1", "picture", "dispatch", "report-a", "report-b", "u2"];

describe.each([["without a card counter", false], ["with a card counter", true]] as const)("a hub %s", (_name, counted) => {
  it("keeps earlier cards above a message being answered when the chat opens", () => {
    expect(order([asked, answered, askedAgain], cards(counted), { settled: false })).toEqual(byTime);
  });

  it("keeps cards shown while idle above the next message", () => {
    expect(order([asked, answered], cards(counted), { settled: true })).toEqual(byTime.slice(0, -1));
    expect(order([asked, answered, askedAgain], cards(counted), { settled: false })).toEqual(byTime);
  });

  it("keeps earlier cards above the finished reply", () => {
    expect(order([asked, answered, askedAgain, answeredAgain], cards(counted), { settled: true })).toEqual(byTime);
  });

  it("keeps them there next to a card that names its row", () => {
    const tied: FeedItem = { ...card("tied", "notice", "09:02", 15, true, { text: "tied" }), after_item_id: "a1" };
    expect(order([asked, answered, askedAgain], [...cards(counted), tied], { settled: false }))
      .toEqual(["u1", "tied", ...byTime.slice(1)]);
  });
});
