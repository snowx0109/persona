// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false })) as typeof window.matchMedia;
});

import { t } from "../../i18n";
import { getState, reset } from "../../lib/store";
import type { AssistantInfo, Session } from "../../lib/types";
import { SidebarDirectionsSection, type SidebarDirectionsSectionProps } from "../SidebarDirections";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const pin = (id: string, tags?: string[], extra: Partial<Session> = {}) => ({
  id,
  conversation: {
    machine_id: "hub", session_id: id, title: id, cwd: "/persona", status: "idle", state: "idle",
    assistant: true, origin: "user", updated_at: "2026-11-10T09:00:00Z", tags, ...extra,
  } as Session,
});
const PINS = [pin("report", ["work"]), pin("trip", ["life"]), pin("notes"), pin("review", ["life", "work"]), pin("launch", ["work"])];

let host: HTMLDivElement;
let root: Root;

const draw = async (props: Partial<SidebarDirectionsSectionProps> = {}) => {
  await act(async () => {
    root.render(
      <SidebarDirectionsSection
        directions={PINS}
        nameOf={(entry) => entry.id}
        renderRow={(entry) => (leading) => <div>{leading}<a href={`/persona/${entry.id}`}>{entry.id}</a></div>}
        reg={() => () => {}}
        hover={() => {}}
        go={() => (e) => e.preventDefault()}
        directionTree={null}
        agentSessions={[]}
        {...props}
      />,
    );
  });
  await act(async () => { await vi.dynamicImportSettled(); });
};
const chooseFilters = (conversation_tag_filters: string[] | null) =>
  Object.assign(getState(), { assistant: { machine_id: "hub", conversations: [], conversation_tag_filters } as unknown as AssistantInfo });
const groups = () => [...host.querySelectorAll<HTMLElement>("[data-pinned-tag-group]")];
const group = (tag: string) => groups().find((el) => el.dataset.pinnedTagGroup === tag)!;
const toggle = (tag: string) => group(tag).querySelector<HTMLButtonElement>("[data-conv-heading] button")!;
const links = (el: Element) => [...el.querySelectorAll("a")].filter((a) => !a.closest("[inert]")).map((a) => a.textContent);
const item = (id: string) => host.querySelector<HTMLElement>(`[data-direction-drag-item="${id}"]`)!;
const drag = (type: string, el: Element, clientY = 0) => act(() => {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(event, { clientY: { value: clientY }, dataTransfer: { value: { setData() {}, effectAllowed: "all", dropEffect: "none" } } });
  el.dispatchEvent(event);
});

beforeEach(() => {
  localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  reset();
});

describe("Pinned's tag groups", () => {
  it("leaves the list as it was while no pinned chat has a tag", async () => {
    await draw({ directions: [pin("a"), pin("b", ["", "  "]), { id: "agent" }], onReorder: () => {} });
    expect(groups()).toEqual([]);
    expect(host.querySelectorAll("[data-conv-heading]")).toHaveLength(1);
    expect([...host.querySelector("[data-conv-rows]")!.children].map((el) => (el as HTMLElement).dataset.directionDragItem)).toEqual(["a", "b", "agent"]);
  });

  it("heads each group with its tag and count, in the user's filter order, untagged chats last", async () => {
    chooseFilters(["work", "unused"]);
    await draw();
    expect(groups().map((el) => [toggle(el.dataset.pinnedTagGroup!).textContent, links(el)])).toEqual([
      ["work", ["report", "review", "launch"]],
      ["life", ["trip"]],
      [t("xiumi-sidebar.uncategorized"), ["notes"]],
    ]);
    expect(group("work").textContent).toContain(t("conversation-groups.group_count", { name: "work", count: 3 }));
  });

  it("folds a group for this browser and tallies what is inside", async () => {
    const counts = new Map([["trip", { needs_you: 1, running: false }]]) as unknown as SidebarDirectionsSectionProps["counts"];
    await draw({ counts });
    expect(group("life").querySelector("[data-testid=state-tally]")).toBeNull();
    act(() => toggle("life").click());
    expect(toggle("life").getAttribute("aria-expanded")).toBe("false");
    expect(links(group("life"))).toEqual([]);
    expect(links(group("work"))).toEqual(["report", "launch"]);
    expect(group("life").querySelector("[data-testid=state-tally]")).not.toBeNull();
    expect(localStorage.getItem("fold:persona.xiumi-pinned-tag-fold:tag:life")).toBe("1");

    act(() => root.unmount());
    root = createRoot(host);
    await draw({ counts });
    expect(toggle("life").getAttribute("aria-expanded")).toBe("false");
  });

  it("opens the folded group of the chat that is opened, and leaves the others folded", async () => {
    localStorage.setItem("fold:persona.xiumi-pinned-tag-fold:tag:life", "1");
    localStorage.setItem("fold:persona.xiumi-pinned-tag-fold:untagged", "1");
    await draw();
    expect(links(group("life"))).toEqual([]);
    await draw({ activeId: "trip" });
    expect(links(group("life"))).toEqual(["trip", "review"]);
    expect(links(group(""))).toEqual([]);
  });

  it("reorders inside a group within the whole order, and offers no drop in another group", async () => {
    const onReorder = vi.fn();
    await draw({ onReorder });
    const handle = item("report").querySelector("[data-direction-drag-handle]")!;
    drag("dragstart", handle);
    drag("dragover", item("trip"), 5);
    drag("drop", item("trip"), 5);
    expect(onReorder).not.toHaveBeenCalled();

    drag("dragstart", handle);
    drag("dragover", item("launch"), 5);
    expect(host.querySelectorAll("[data-direction-drop-line]")).toHaveLength(1);
    drag("drop", item("launch"), 5);
    expect(onReorder).toHaveBeenCalledWith(["trip", "notes", "review", "launch", "report"]);
  });

  it("clears the drop line over another group and over a heading, and does not bring it back", async () => {
    await draw({ onReorder: () => {} });
    const lines = () => host.querySelectorAll("[data-direction-drop-line]").length;
    drag("dragstart", item("report").querySelector("[data-direction-drag-handle]")!);
    drag("dragover", item("launch"), 5);
    expect(lines()).toBe(1);
    drag("dragover", item("trip"), 5);
    expect(lines()).toBe(0);
    drag("dragover", toggle("work"), 5);
    expect(lines()).toBe(0);
    drag("dragover", item("launch"), 5);
    expect(lines()).toBe(1);
    drag("dragover", toggle("work"), 5);
    expect(lines()).toBe(0);
  });

  it("ends the drag dropped in another group, with no dragend to follow", async () => {
    const onReorder = vi.fn();
    await draw({ onReorder });
    drag("dragstart", item("report").querySelector("[data-direction-drag-handle]")!);
    expect(host.querySelectorAll("[data-direction-dragging]")).toHaveLength(1);
    drag("dragover", item("launch"), 5);
    drag("drop", item("trip"), 5);
    expect(host.querySelectorAll("[data-direction-dragging], [data-direction-drop-line]")).toHaveLength(0);
    drag("drop", item("launch"), 5);
    expect(onReorder).not.toHaveBeenCalled();
  });
});
