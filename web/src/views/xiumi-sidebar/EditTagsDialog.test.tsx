// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AssistantInfo, Session } from "../../lib/types";
import type { PublicPlacements } from "../../lib/ui-placements-client";

const hub = vi.hoisted(() => ({
  puts: [] as { path: string; tags: string[]; manager?: string }[],
  answers: [] as { done: () => void; refuse: (error: unknown) => void }[],
  refresh: vi.fn(async () => true),
  toast: vi.fn(),
  placements: undefined as PublicPlacements | undefined,
}));
vi.hoisted(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
});
vi.mock("../../lib/api", async (original) => ({
  ...(await original<typeof import("../../lib/api")>()),
  api: (path: string, init?: { method?: string; json?: { tags: string[] }; headers?: Record<string, string> }) => {
    if (init?.method !== "PUT" || !path.endsWith("/tags")) return new Promise(() => {});
    hub.puts.push({ path, tags: init.json!.tags, ...(init.headers && { manager: Object.values(init.headers)[0] }) });
    return new Promise<void>((done, refuse) => hub.answers.push({ done, refuse }));
  },
}));
vi.mock("../../lib/store", async (original) => ({ ...(await original<typeof import("../../lib/store")>()), refreshAssistant: hub.refresh }));
vi.mock("../../lib/ui-placements-client", async (original) => ({ ...(await original<typeof import("../../lib/ui-placements-client")>()), usePublicUIPlacements: () => hub.placements }));
vi.mock("../../ui/atoms", async (original) => ({ ...(await original<typeof import("../../ui/atoms")>()), toast: hub.toast }));

import { t } from "../../i18n";
import { ApiError } from "../../lib/api";
import { chooseManager } from "../../lib/manager-choice";
import { getState, patchAssistant, reset } from "../../lib/store";
import { TAGS_MAX } from "../../lib/conversation-list";
import type { MenuItem } from "../../ui/atoms";
import { ConversationRowMenu, type ConversationRowMenuProps } from "../ConversationRowMenu";
import { applySidebarConversationMenuPlacements, resolveSidebarConversationMenuPlacements, SIDEBAR_CONVERSATION_MENU_ENTRY_IDS, SIDEBAR_CONVERSATION_MENU_REGION } from "../sidebar-conversation-menu-placements";
import { EditTagsDialog } from "./EditTagsDialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const chat = (session_id: string, tags?: string[]) => ({
  machine_id: "hub", session_id, title: session_id, cwd: "/persona", status: "offline", state: "idle", assistant: true, origin: "user",
  updated_at: "2026-11-10T09:00:00Z", tags,
}) as Session;

let host: HTMLDivElement;
let root: Root;
const flush = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
const assistant = (conversations: Session[], extra: Partial<AssistantInfo> = {}) =>
  Object.assign(getState(), { assistant: { machine_id: "hub", main: "main", leaders: [], conversations, ...extra } as unknown as AssistantInfo });
const draw = (s: Session, anchor?: HTMLElement) => act(async () => root.render(<EditTagsDialog s={s} anchor={anchor} onClose={() => {}} />));
/** The hub lists other tags for the chat: the store takes them, and the sidebar hands the dialog the new row. */
const list = async (s: Session, tags: string[]) => {
  const next = { ...s, tags };
  const conversations = getState().assistant!.conversations.map((c) => (c.session_id === s.session_id ? next : c));
  await act(async () => patchAssistant({ conversations } as Partial<AssistantInfo>));
  await draw(next);
};
const close = () => act(async () => root.render(null));
const sent = () => hub.puts.map((put) => put.tags);
const answer = async (at: number, refusal?: unknown) => {
  if (refusal === undefined) hub.answers[at].done();
  else hub.answers[at].refuse(refusal);
  await flush();
};
const boxes = () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] [role="checkbox"]')];
const box = (tag: string) => boxes().find((el) => el.textContent === tag)!;
const ticked = () => boxes().filter((el) => el.getAttribute("aria-checked") === "true").map((el) => el.textContent);
const alertText = () => document.querySelector('[role="dialog"] [role="alert"]')?.textContent;
const add = async (tag: string) => {
  const input = document.querySelector<HTMLInputElement>('[role="dialog"] input')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, tag);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => input.form!.requestSubmit());
};

beforeEach(() => {
  hub.puts = [];
  hub.answers = [];
  hub.refresh.mockReset().mockResolvedValue(true);
  hub.toast.mockClear();
  hub.placements = undefined;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  act(() => root.unmount());
  // a chat's writes outlive its editor: let them end, so the next test's chat of the same id starts clean
  for (let i = 0; i < hub.answers.length; i++) await answer(i);
  host.remove();
  reset();
});

describe("EditTagsDialog", () => {
  it("lists the tags in use, the filter entries first, with the chat's own ticked", async () => {
    const s = chat("a b", ["work"]);
    assistant([s, chat("c", ["life", "work"])], { conversation_groups: [], conversation_tag_filters: ["work", "someday"] });
    await draw(s);
    expect(boxes().map((el) => el.textContent)).toEqual(["work", "someday", "life"]);
    expect(ticked()).toEqual(["work"]);
  });

  it("saves a tick, an untick and a new tag at once, and reads the sidebar again", async () => {
    const s = chat("a b", ["work"]);
    assistant([s, chat("c", ["life"])]);
    await draw(s);
    act(() => box("life").click());
    expect(ticked()).toEqual(["life", "work"]);
    expect(hub.puts).toMatchObject([{ path: "/assistant/conversations/a%20b/tags", tags: ["work", "life"] }]);
    hub.answers[0].done();
    await flush();
    expect(hub.refresh).toHaveBeenCalledTimes(1);

    await list(s, ["work", "life"]);
    act(() => box("work").click());
    hub.answers[1].done();
    await flush();
    await list(s, ["life"]);
    await add(" trip ");
    expect(hub.puts.slice(1).map((put) => put.tags)).toEqual([["life"], ["life", "trip"]]);
  });

  it("sends one write at a time, the newest set last", async () => {
    const s = chat("a", []);
    assistant([s, chat("b", ["x", "y", "z"])]);
    await draw(s);
    for (const tag of ["x", "y", "z"]) act(() => box(tag).click());
    expect(hub.puts.map((put) => put.tags)).toEqual([["x"]]);
    hub.answers[0].done();
    await flush();
    expect(hub.puts.map((put) => put.tags)).toEqual([["x"], ["x", "y", "z"]]);
    expect(ticked()).toEqual(["x", "y", "z"]);
  });

  it("puts the saved tags back and says why when the hub refuses", async () => {
    const s = chat("a", ["work"]);
    assistant([s]);
    await draw(s);
    act(() => box("work").click());
    expect(ticked()).toEqual([]);
    hub.answers[0].refuse(new ApiError(400, "no", {}));
    await flush();
    expect(ticked()).toEqual(["work"]);
    expect(alertText()).toContain("no");
    expect(hub.toast).not.toHaveBeenCalled();
  });

  it("says a refusal in a toast once it is closed", async () => {
    const s = chat("a", ["work"]);
    assistant([s]);
    await draw(s);
    act(() => box("work").click());
    act(() => root.render(null));
    hub.answers[0].refuse(new ApiError(400, "no", {}));
    await flush();
    expect(hub.toast).toHaveBeenCalledWith(expect.stringContaining("no"), "error");
  });

  it("goes on from the newest set when it is closed and opened again, one write at a time", async () => {
    const s = chat("a", []);
    assistant([s, chat("b", ["x", "y", "z"])]);
    await draw(s);
    act(() => box("x").click());
    for (const tag of ["y", "z"]) {
      await close();
      await draw(s);
      act(() => box(tag).click());
    }
    expect(ticked()).toEqual(["x", "y", "z"]);
    expect(sent()).toEqual([["x"]]);
    await answer(0);
    expect(sent()).toEqual([["x"], ["x", "y", "z"]]);
    await answer(1);
    expect(hub.puts).toHaveLength(2);
    expect(hub.refresh).toHaveBeenCalledTimes(1);
  });

  it("keeps two chats' writes apart, whichever is answered first", async () => {
    const [a, b] = [chat("a", []), chat("b", [])];
    assistant([a, b, chat("c", ["x", "y"])]);
    await draw(a);
    act(() => box("x").click());
    await close();
    await draw(b);
    act(() => box("y").click());
    expect(hub.puts.map((put) => [put.path.split("/")[3], put.tags])).toEqual([["a", ["x"]], ["b", ["y"]]]);
    hub.refresh.mockResolvedValue(false);
    await answer(1);
    expect(ticked()).toEqual(["y"]);
    await answer(0);
    expect(ticked()).toEqual(["y"]);
    await close();
    await draw(a);
    expect(ticked()).toEqual(["x"]);
    await list(a, ["x"]);
    await list(b, ["y"]);
    expect(ticked()).toEqual(["y"]);
  });

  it("still sends what was chosen while a write was failing", async () => {
    const s = chat("a", []);
    assistant([s, chat("b", ["x", "y"])]);
    await draw(s);
    act(() => box("x").click());
    act(() => box("y").click());
    await answer(0, new ApiError(503, "busy", {}));
    expect(sent()).toEqual([["x"], ["x", "y"]]);
    expect(ticked()).toEqual(["x", "y"]);
    hub.refresh.mockResolvedValue(false);
    await answer(1);
    expect(ticked()).toEqual(["x", "y"]);
    expect(alertText()).toBeUndefined();
    await list(s, ["x", "y"]);
  });

  it("goes back to the last set the hub took when a later one is refused", async () => {
    const s = chat("a", []);
    assistant([s, chat("b", ["x", "y"])]);
    hub.refresh.mockResolvedValue(false);
    await draw(s);
    act(() => box("x").click());
    act(() => box("y").click());
    await answer(0);
    await answer(1, new ApiError(503, "busy", {}));
    expect(ticked()).toEqual(["x"]);
    expect(alertText()).toContain("busy");
    await list(s, ["x"]);
  });

  it("keeps a saved set that was not read back, until the hub lists another", async () => {
    const s = chat("a", ["work"]);
    assistant([s, chat("b", ["life"])]);
    for (const unread of [() => Promise.resolve(false), () => Promise.reject(new Error("offline"))]) {
      hub.refresh.mockImplementation(unread);
      await list(s, ["work"]);
      act(() => box("life").click());
      await answer(hub.answers.length - 1);
      expect(ticked()).toEqual(["life", "work"]);
      await close();
      await draw(s);
      expect(ticked()).toEqual(["life", "work"]);
      await list(s, ["life"]);
      expect(ticked()).toEqual(["life"]);
      // and it does not come back with the list the write was made on
      await list(s, ["work"]);
      expect(ticked()).toEqual(["work"]);
    }
  });

  it("goes on from what the hub took in an earlier round when a later one is neither saved nor read back", async () => {
    const s = chat("a", ["a"]);
    assistant([s, chat("other", ["b", "c", "d"])]);
    hub.refresh.mockResolvedValue(false);
    await draw(s);
    act(() => box("b").click());
    await answer(0);
    expect(ticked()).toEqual(["a", "b"]);
    act(() => box("c").click());
    await answer(1, new ApiError(503, "busy", {}));
    expect(ticked()).toEqual(["a", "b"]);
    expect(alertText()).toContain("busy");
    await close();
    await draw(s);
    act(() => box("d").click());
    expect(sent()).toEqual([["a", "b"], ["a", "b", "c"], ["a", "b", "d"]]);
    await answer(2);
    // a list read before the last write came through does not put an older set back
    await list(s, ["a", "b"]);
    expect(ticked()).toEqual(["a", "b", "d"]);
    await list(s, ["a", "b", "d"]);
    // the hub's list has caught up, so what it lists next counts, an older set included
    await list(s, ["a"]);
    expect(ticked()).toEqual(["a"]);
  });

  const GROUPS = { conversation_groups_conditional: true, conversation_pins_orthogonal: true, conversation_groups: [{ tag: "trip", color: "blue" }], pinned_conversations: [{ conversation_id: "a", machine_id: "hub" }] } as Partial<AssistantInfo>;

  it("offers no sidebar group's name, and says why one is not taken", async () => {
    const s = chat("a", ["work"]);
    assistant([s, chat("b", ["trip", "life"])], { ...GROUPS, conversation_tag_filters: ["trip", "work"] });
    await draw(s);
    expect(boxes().map((el) => el.textContent)).toEqual(["work", "life"]);
    await add(" trip ");
    expect(alertText()).toBe(t("xiumi-sidebar.tag_is_group", { tag: "trip" }));
    expect(document.querySelector<HTMLInputElement>('[role="dialog"] input')!.value).toBe(" trip ");
    expect(hub.puts).toEqual([]);
  });

  it("takes the filter entries for groups while no list of groups was saved, as the hub does", async () => {
    const s = chat("a", []);
    assistant([s, chat("b", ["life"])], { ...GROUPS, conversation_groups: undefined, conversation_tag_filters: ["trip"] });
    await draw(s);
    expect(boxes().map((el) => el.textContent)).toEqual(["life"]);
    await add("trip");
    expect(alertText()).toBe(t("xiumi-sidebar.tag_is_group", { tag: "trip" }));
    expect(hub.puts).toEqual([]);
  });

  it("drops a name that became a group's while it waited", async () => {
    const s = chat("a", []);
    const chats = [s, chat("b", ["life", "work"])];
    assistant(chats, GROUPS);
    await draw(s);
    act(() => box("life").click());
    act(() => box("work").click());
    assistant(chats, { ...GROUPS, conversation_groups: [{ tag: "work", color: "blue" }] });
    await answer(0);
    expect(sent()).toEqual([["life"], ["life"]]);
    await answer(1);
    expect(alertText()).toBe(t("xiumi-sidebar.tag_is_group", { tag: "work" }));
  });

  it.each([["stays away", false], ["comes back", true]])("sends nothing that waited once the assistant is switched, when the user %s", async (_, back) => {
    const s = chat("a", []);
    const chats = [s, chat("b", ["life", "work"])];
    const first = { ...GROUPS, manager: "first" };
    chooseManager("first");
    try {
      assistant(chats, first);
      await draw(s);
      act(() => box("life").click());
      act(() => box("work").click());
      await close();
      chooseManager("second");
      // meanwhile the first assistant makes a group of the waiting tag, which this page cannot know
      if (back) {
        chooseManager("first");
        assistant(chats, first);
      }
      await answer(0);
      expect(hub.puts.map((put) => [put.tags, put.manager])).toEqual([[["life"], "first"]]);
      expect(hub.toast).toHaveBeenCalledWith(t("xiumi-sidebar.not_sent"), "error");
      expect(hub.refresh).toHaveBeenCalledTimes(back ? 1 : 0);
      if (back) return;
      // the write that did go through still counts over the list kept from before it
      chooseManager("first");
      assistant(chats, first);
      await list(s, []);
      expect(ticked()).toEqual(["life"]);
      await list(s, ["life"]);
    } finally {
      chooseManager(null);
    }
  });

  describe("closed after its row was redrawn", () => {
    const row = (inner = '<a href="/persona/a">a</a>') => {
      const root = document.createElement("div");
      root.dataset.sidebarRoot = "";
      root.innerHTML = inner;
      host.before(root);
      return root;
    };
    const frames = () => act(async () => { for (let i = 0; i < 3; i++) await new Promise((done) => requestAnimationFrame(done)); });

    it("gives the focus to the row as it is now", async () => {
      const before = row();
      const anchor = before.querySelector("a")!;
      anchor.focus();
      const s = chat("a", []);
      assistant([s]);
      await draw(s, anchor);
      before.remove();
      const now = row();
      await close();
      expect(document.activeElement).toBe(now.querySelector("a"));
      now.remove();
    });

    it("gives it to the heading of a folded group, once a write that was under way redrew the row", async () => {
      const before = row();
      const anchor = before.querySelector("a")!;
      anchor.focus();
      const s = chat("a", []);
      assistant([s, chat("b", ["x"])]);
      await draw(s, anchor);
      act(() => box("x").click());
      await close();
      expect(document.activeElement).toBe(anchor);
      before.remove();
      const now = row('<div data-pinned-tag-group="x"><div data-conv-heading><button>x</button></div><div inert><a href="/persona/a">a</a></div></div>');
      await answer(0);
      await frames();
      expect(document.activeElement).toBe(now.querySelector("button"));
      now.remove();
    });

    it("leaves a focus moved since alone", async () => {
      const before = row();
      const s = chat("a", []);
      assistant([s]);
      await draw(s, before.querySelector("a")!);
      const elsewhere = document.createElement("button");
      host.before(elsewhere);
      elsewhere.focus();
      before.remove();
      const now = row();
      await close();
      await frames();
      expect(document.activeElement).toBe(elsewhere);
      now.remove();
      elsewhere.remove();
    });
  });

  it("refuses what the hub would before asking it", async () => {
    const s = chat("a", Array.from({ length: TAGS_MAX }, (_, i) => `t${i}`));
    assistant([s, chat("b", ["one more"])]);
    await draw(s);
    expect(box("one more").disabled).toBe(true);
    await add("new");
    expect(alertText()).toBe(t("assistant-history.tag_count_limit", { max: TAGS_MAX }));
    await add("x".repeat(33));
    expect(alertText()).toBe(t("assistant-history.tag_too_long", { max: 32 }));
    expect(hub.puts).toEqual([]);
  });
});

describe("a pinned chat's menu", () => {
  let items: MenuItem[];
  const open = async (props: Partial<ConversationRowMenuProps>) => {
    items = [];
    await act(async () => root.render(
      <ConversationRowMenu s={chat("a", ["work"])} main={false} anchor={host} onClose={() => {}} {...props}
        deps={{ canDelete: true, mainCapabilities: {}, renderMenu: (menu) => { items = [...menu.items]; return null; }, ...props.deps }} />,
    ));
  };
  const keys = () => items.map((each) => each.key);

  it("offers Edit tags after Rename, and opens the dialog in the menu's place", async () => {
    assistant([chat("a", ["work"])]);
    await open({ pinned: true });
    expect(keys()[keys().indexOf("rename") + 1]).toBe("tags");
    act(() => void items.find((each) => each.key === "tags")!.onSelect());
    await act(async () => { await vi.dynamicImportSettled(); });
    expect(ticked()).toEqual(["work"]);
  });

  it("keeps it in a menu whose layout was changed, Rename hidden or not, without a place in that layout", async () => {
    assistant([chat("a", ["work"])]);
    for (const [rename, before] of [["pinned", "rename"], ["hidden", "archive"]] as const) {
      const entries = SIDEBAR_CONVERSATION_MENU_ENTRY_IDS.map((id) => ({ id, visibility: id.endsWith("-rename") ? rename : "more", binding: { hosts: ["web"] } }));
      const baseline = [{ region_id: SIDEBAR_CONVERSATION_MENU_REGION, scope: "global", entries }];
      hub.placements = { layout: { owner: { kind: "hub_public", hub_scope: "hub", manager_id: "m" }, revision: "1", baseline, overrides: [] }, recommendation: { digest: "d", baseline } } as unknown as PublicPlacements;
      await open({ pinned: true });
      expect(keys().filter((key) => key === "tags")).toHaveLength(1);
      expect(keys().includes("rename")).toBe(rename === "pinned");
      expect(keys()[keys().indexOf("tags") - 1]).toBe(before);
    }
    const tags = items.filter((each) => each.key === "tags");
    expect(applySidebarConversationMenuPlacements(tags, resolveSidebarConversationMenuPlacements(undefined, "regular"))).toEqual([]);
  });

  it("offers it to no other chat", async () => {
    assistant([chat("a")]);
    for (const props of [{ pinned: false }, { pinned: true, main: true }, { pinned: true, builtIn: true }]) {
      await open(props);
      expect(keys()).toContain("copy");
      expect(keys()).not.toContain("tags");
    }
  });

  it("offers it to a leader only where leaders are what Pinned lists", async () => {
    assistant([chat("a")]);
    await open({ leader: true });
    expect(keys()).toContain("tags");
    assistant([chat("a")], { conversation_pins_orthogonal: true });
    await open({ leader: true, pinned: false });
    expect(keys()).not.toContain("tags");
  });

  it("moves a direction among the rows of its group", async () => {
    const saveLeaderOrder = vi.fn(async (_order: string[]) => {});
    assistant([chat("a", ["work"]), chat("b"), chat("c", ["work"])], { leaders: ["a", "b", "c"] });
    await open({ leader: true, leaderOrder: ["a", "b", "c"], deps: { canDelete: true, mainCapabilities: {}, saveLeaderOrder, renderMenu: (menu) => { items = [...menu.items]; return null; } } });
    expect(items.find((each) => each.key === "leader-move-up")!.disabled).toBe(true);
    act(() => void items.find((each) => each.key === "leader-move-down")!.onSelect());
    expect(saveLeaderOrder).toHaveBeenCalledWith(["b", "c", "a"]);
  });
});
