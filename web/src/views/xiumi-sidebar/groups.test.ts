import { describe, expect, it } from "vitest";
import type { SidebarDirectionEntry } from "../../lib/direction-conversations";
import type { AssistantInfo } from "../../lib/types";
import { orderTags, pinnedPeers, pinnedTagFoldKey, pinnedTagGroups, savableTags, sidebarGroupNames, UNTAGGED } from "./groups";

const entry = (id: string, tags?: string[]) => ({ id, conversation: { session_id: id, tags } }) as unknown as SidebarDirectionEntry;
const drawn = (entries: SidebarDirectionEntry[], chosen?: string[] | null) =>
  pinnedTagGroups(entries, chosen).map((group) => [group.tag, group.entries.map((each) => each.id)]);

describe("orderTags", () => {
  it("puts the user's filter entries first, in their order, and the other tags after them by name", () => {
    expect(orderTags(["b10", "life", "b2", "work", "work"], ["work", "unused", "life"])).toEqual(["work", "life", "b2", "b10"]);
    expect(orderTags(["b", "a"], null)).toEqual(["a", "b"]);
    expect(orderTags(["b", "a"], [])).toEqual(["a", "b"]);
  });
});

describe("pinnedTagGroups", () => {
  it("draws each chat once, under the first of its tags in the groups' order, untagged ones last", () => {
    const entries = [entry("none"), entry("both", ["life", "work"]), entry("life", ["life"]), { id: "agent" }, entry("work", ["work"])];
    expect(drawn(entries, ["work"])).toEqual([["work", ["both", "work"]], ["life", ["life"]], [UNTAGGED, ["none", "agent"]]]);
    expect(drawn(entries)).toEqual([["life", ["both", "life"]], ["work", ["work"]], [UNTAGGED, ["none", "agent"]]]);
  });

  it("keeps the groups where they are when the rows change places", () => {
    const entries = [entry("1", ["b"]), entry("2", ["a"]), entry("3", ["b"])];
    expect(drawn(entries).map(([tag]) => tag)).toEqual(["a", "b"]);
    expect(drawn([...entries].reverse()).map(([tag]) => tag)).toEqual(["a", "b"]);
  });

  it("takes blank tags for none, and a padded or repeated one for the tag itself", () => {
    const entries = [entry("empty", [""]), entry("blank", ["   "]), entry("work", [" work ", "work"]), entry("mixed", ["", "work"])];
    expect(drawn(entries, [" work ", " "])).toEqual([["work", ["work", "mixed"]], [UNTAGGED, ["empty", "blank"]]]);
    expect(drawn([entry("1", [""]), entry("2", [" "])])).toEqual([[UNTAGGED, ["1", "2"]]]);
    expect(orderTags(["", " ", "a"], [""])).toEqual(["a"]);
  });

  it("draws no empty group", () => {
    expect(drawn([entry("1", ["a"])], ["b", "a"])).toEqual([["a", ["1"]]]);
  });
});

it("steps over the rows of the same group, and over all of them without tags", () => {
  const tags: Record<string, string[]> = { a: ["work"], c: ["work"] };
  expect(pinnedPeers(["a", "b", "c"], "a", (id) => tags[id], null)).toEqual(["a", "c"]);
  expect(pinnedPeers(["a", "b", "c"], "b", () => undefined, null)).toEqual(["a", "b", "c"]);
  expect(pinnedPeers(["a"], "gone", () => undefined, null)).toEqual([]);
});

it("keeps a tag's fold apart from the untagged group's", () => {
  expect(pinnedTagFoldKey("untagged")).not.toBe(pinnedTagFoldKey(UNTAGGED));
  expect(pinnedTagFoldKey("工作 1")).toBe(`persona.xiumi-pinned-tag-fold:tag:${encodeURIComponent("工作 1")}`);
});

describe("a sidebar group's name", () => {
  const profile = (extra: Record<string, unknown>) => ({
    conversation_groups_conditional: true, conversation_pins_orthogonal: true, conversation_groups: [{ tag: "trip", color: "blue" }],
    pinned_conversations: [{ conversation_id: "pinned", machine_id: "hub" }],
    conversations: [{ session_id: "pinned", tags: ["work"] }, { session_id: "grouped", tags: ["trip", "work"] }], ...extra,
  }) as unknown as AssistantInfo;

  it("is one of the saved groups, else of the filter entries that stand in for them", () => {
    expect([...sidebarGroupNames(profile({ conversation_tag_filters: ["work"] }))]).toEqual(["trip"]);
    expect([...sidebarGroupNames(profile({ conversation_groups: undefined, conversation_tag_filters: ["work", " life "] }))]).toEqual(["work", "life"]);
    expect([...sidebarGroupNames(null)]).toEqual([]);
  });

  it("is never sent for a pinned chat", () => {
    expect(savableTags(["work", "trip", " trip "], profile({}), "pinned")).toEqual(["work"]);
    expect(savableTags(["work"], profile({ conversations: [{ session_id: "pinned", tags: ["trip"] }] }), "pinned")).toEqual(["work"]);
  });

  it("stays on a chat that is in the group and not pinned", () => {
    expect(savableTags(["life"], profile({}), "grouped")).toEqual(["life", "trip"]);
  });
});
