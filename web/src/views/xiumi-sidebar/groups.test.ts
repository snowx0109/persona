import { describe, expect, it } from "vitest";
import type { SidebarDirectionEntry } from "../../lib/direction-conversations";
import { orderTags, pinnedPeers, pinnedTagFoldKey, pinnedTagGroups, UNTAGGED } from "./groups";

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
