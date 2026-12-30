// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AssistantInfo, Session } from "../../lib/types";

const hub = vi.hoisted(() => ({
  puts: [] as { path: string; tags: string[] }[],
  answers: [] as { done: () => void; refuse: (error: unknown) => void }[],
  refresh: vi.fn(async () => {}),
  toast: vi.fn(),
}));
vi.hoisted(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
});
vi.mock("../../lib/api", async (original) => ({
  ...(await original<typeof import("../../lib/api")>()),
  api: (path: string, init?: { method?: string; json?: { tags: string[] } }) => {
    if (init?.method !== "PUT" || !path.endsWith("/tags")) return new Promise(() => {});
    hub.puts.push({ path, tags: init.json!.tags });
    return new Promise<void>((done, refuse) => hub.answers.push({ done, refuse }));
  },
}));
vi.mock("../../lib/store", async (original) => ({ ...(await original<typeof import("../../lib/store")>()), refreshAssistant: hub.refresh }));
vi.mock("../../ui/atoms", async (original) => ({ ...(await original<typeof import("../../ui/atoms")>()), toast: hub.toast }));

import { t } from "../../i18n";
import { ApiError } from "../../lib/api";
import { getState, reset } from "../../lib/store";
import { TAGS_MAX } from "../../lib/conversation-list";
import type { MenuItem } from "../../ui/atoms";
import { ConversationRowMenu, type ConversationRowMenuProps } from "../ConversationRowMenu";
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
const draw = (s: Session) => act(async () => root.render(<EditTagsDialog s={s} onClose={() => {}} />));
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
  hub.refresh.mockClear();
  hub.toast.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  reset();
});

describe("EditTagsDialog", () => {
  it("lists the tags in use, the filter entries first, with the chat's own ticked", async () => {
    const s = chat("a b", ["work"]);
    assistant([s, chat("c", ["life", "work"])], { conversation_tag_filters: ["work", "someday"] });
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
    expect(hub.puts).toEqual([{ path: "/assistant/conversations/a%20b/tags", tags: ["work", "life"] }]);
    hub.answers[0].done();
    await flush();
    expect(hub.refresh).toHaveBeenCalledTimes(1);

    await draw({ ...s, tags: ["work", "life"] });
    act(() => box("work").click());
    hub.answers[1].done();
    await flush();
    await draw({ ...s, tags: ["life"] });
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

  it("offers it to no other chat", async () => {
    assistant([chat("a")]);
    for (const props of [{ pinned: false }, { pinned: true, main: true }, { pinned: true, builtIn: true }]) {
      await open(props);
      expect(keys()).toContain("copy");
      expect(keys()).not.toContain("tags");
    }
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
