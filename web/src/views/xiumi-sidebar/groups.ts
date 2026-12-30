import { isConversationPinned } from "../../lib/assistant-conversation-pins";
import { conversationGroups, groupsSupported } from "../../lib/conversation-groups";
import { normalizeTags } from "../../lib/conversation-list";
import type { SidebarDirectionEntry } from "../../lib/direction-conversations";
import type { AssistantInfo } from "../../lib/types";

/** The group of the rows without a tag. Tags are normalized before they are grouped, so none of them is empty. */
export const UNTAGGED = "";

export interface PinnedTagGroup {
  tag: string;
  entries: SidebarDirectionEntry[];
}

/** The user's filter entries in their order, then the other tags by name: an order that activity, a drag inside a group
 *  or a newly pinned chat cannot change. */
export function orderTags(tags: Iterable<string>, chosen: readonly string[] | null | undefined): string[] {
  const rest = new Set(normalizeTags([...tags]));
  const first = normalizeTags([...chosen ?? []]).filter((tag) => rest.delete(tag));
  return [...first, ...[...rest].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))];
}

/** Pinned's rows by tag, in the order they came in. A chat with several tags is in the first of their groups only, and
 *  the rows without a tag (an outside Agent has none) come last. Groups are never empty. */
export function pinnedTagGroups(directions: readonly SidebarDirectionEntry[], chosen: readonly string[] | null | undefined): PinnedTagGroup[] {
  const tagsOf = (entry: SidebarDirectionEntry) => normalizeTags(entry.conversation?.tags ?? []);
  const byTag = new Map(orderTags(directions.flatMap(tagsOf), chosen).map((tag): [string, SidebarDirectionEntry[]] => [tag, []]));
  const order = [...byTag.keys()];
  byTag.set(UNTAGGED, []);
  for (const entry of directions) {
    const tags = tagsOf(entry);
    byTag.get(order.find((tag) => tags.includes(tag)) ?? UNTAGGED)!.push(entry);
  }
  return [...byTag].filter(([, entries]) => entries.length > 0).map(([tag, entries]) => ({ tag, entries }));
}

/** The pinned ids drawn in one group with `id`: the rows Move up / Move down steps over. All of them without tags. */
export function pinnedPeers(
  ids: readonly string[],
  id: string,
  tagsOf: (id: string) => string[] | undefined,
  chosen: readonly string[] | null | undefined,
): string[] {
  const entries = ids.map((each) => ({ id: each, conversation: { tags: tagsOf(each) } }) as SidebarDirectionEntry);
  return pinnedTagGroups(entries, chosen).find((group) => group.entries.some((entry) => entry.id === id))?.entries.map((entry) => entry.id) ?? [];
}

/** The names of the sidebar's groups. A group is a tag too, but a chat is in a group or pinned, never both: the hub
 *  unpins a chat whose tags name a group. */
export const sidebarGroupNames = (assistant: AssistantInfo | null | undefined): ReadonlySet<string> =>
  new Set(conversationGroups(assistant).map((group) => group.tag.trim()));

/** What may be sent as the chat's tags: no group's name, so that saving tags never moves the chat. One not pinned (a
 *  direction, or a chat moved while its tags were on their way) keeps the name of the group it is in; so does any chat
 *  of an older hub, which unpins nothing. */
export function savableTags(tags: readonly string[], assistant: AssistantInfo | null | undefined, id: string): string[] {
  const names = sidebarGroupNames(assistant);
  const held = groupsSupported(assistant) && isConversationPinned(assistant, id)
    ? []
    : (assistant?.conversations?.find((c) => c.session_id === id)?.tags ?? []).filter((tag) => names.has(tag));
  return normalizeTags([...tags.filter((tag) => !names.has(tag.trim())), ...held]);
}

/** `useFolded` keeps it as `fold:<key>`. */
export const pinnedTagFoldKey = (tag: string) =>
  `persona.xiumi-pinned-tag-fold:${tag === UNTAGGED ? "untagged" : `tag:${encodeURIComponent(tag)}`}`;
