// By repository's rows: a computer's repositories, their working trees and the conversations placed under them. Loaded
// with the projection that builds them (lib/agent-repos.ts), so the first screen, which seldom draws them, carries neither.
import { useId, useLayoutEffect, useRef } from "react";
import { t } from "../i18n";
import { isQuiet } from "../lib/agent-groups";
import { useHeldSeenOrder } from "../lib/seen-rows";
import type { RepoMachine, RepoTree, RepoWorktree } from "../lib/agent-repos-core";
import { showsWorktreeLevel } from "../lib/agent-repos-level";
import type { ChildStates } from "../lib/herdr-tree";
import { machineWithHub } from "../lib/mesh";
import { useStore } from "../lib/store";
import type { Machine, Session } from "../lib/types";
import { Collapse, cx, SidebarFoldChevron } from "../ui/atoms";
import { StatusMark } from "../ui/StatusMark";
import { Icon } from "../ui/icons";
import { InfoTip } from "../ui/InfoTip";
import { contextMenuProps } from "../ui/context-menu";
import { useFolded } from "../lib/use-folded";
import { stateCount } from "../lib/state-labels";
import { neverConnected } from "../lib/computer-reads";
import { type GoFn, holdsRow, type RegFn, rowKey, type RowMenuFn, Section, SidebarGroup } from "./SidebarParts";
import { SessionRow, UnreadTally, unreadShown } from "./shell/navigation/SidebarRows";
import { WindowedRows } from "./WindowedRows";
import { workspacePin, type WorkspaceTarget } from "../lib/workspace-catalog";
import { selectWorkspace, useWorkspaceSelection } from "../lib/workspace-selection";
import { repoPlacementKey } from "../lib/sidebar-code-projects";
import { AtsSidebarSessions, FoldChevron, HeadingMenuButton, MENU_HIDES, MENU_TOUCH_ROOM, SessionTally, SpaceMarks, type WorkspaceTreeActions } from "./SidebarTree";

export { projectConversations } from "../lib/sidebar-code-projects";

const holdsWorkspace = (w: RepoWorktree, key?: string): boolean => Boolean(key && (w.key === key || w.children.some((child) => holdsWorkspace(child, key))));

/** A conversation's sidebar key, scoped the same way as the projection's rows (session ids are unique within the shown manager). */
const holdsConversation = (conversations: readonly Session[] | undefined, activeKey: string) => Boolean(conversations?.some((c) => activeKey === `j:${c.session_id}`));
type CodeProjectTreeProps = {
  conversations?: ReadonlyMap<string, Session[]>;
  renderConversation?: (s: Session) => React.ReactElement;
  arrangeConversationDown?: (e: React.PointerEvent<HTMLElement>) => void;
  preloadConversationArrange?: () => void;
};
type ConversationArrangeProps = Pick<CodeProjectTreeProps, "arrangeConversationDown" | "preloadConversationArrange">;

function conversationArrangeProps(props: ConversationArrangeProps) {
  return { onPointerDown: props.arrangeConversationDown, onPointerEnter: props.preloadConversationArrange };
}

/** A separate chat tally keeps the existing Agent count and its definitions unchanged when a machine or the whole
 *  Agents block is folded. Only unread conversations hidden by that fold are added. */
function HiddenConversationUnread({ conversations, show }: { conversations?: readonly Session[]; show: boolean }) {
  const unread = show ? conversations?.filter(unreadShown).length ?? 0 : 0;
  return <UnreadTally n={unread} />;
}

/** One computer in the repository tree: header folds the whole computer; flat when only one computer has agents. */
export function RepoMachineSection({ m, flat, machines, reg, hover, activeKey, go, onRowMenu, conversations, renderConversation, arrangeConversationDown, preloadConversationArrange, ...actions }: { m: RepoMachine; flat: boolean; machines: Machine[]; reg: RegFn; hover: (k: string | null) => void; activeKey: string; go: GoFn; onRowMenu: RowMenuFn } & WorkspaceTreeActions & CodeProjectTreeProps) {
  const online = m.machine.online;
  const selected = useWorkspaceSelection();
  const onSelectWorkspace = (target: WorkspaceTarget) => { selectWorkspace(target); actions.onSelectWorkspace?.(target); };
  const repoConversations = (key: string) => conversations?.get(repoPlacementKey(m.machine.id, key));
  const machineConversations = m.repos.flatMap((r) => repoConversations(r.key) ?? []);
  const arrange = { arrangeConversationDown, preloadConversationArrange };
  const [folded, toggle] = useFolded(m.foldKey, !online, { holds: Boolean(m.ats?.some((s) => rowKey(s) === activeKey)) || m.repos.some((r) => holdsConversation(repoConversations(r.key), activeKey) || r.worktrees.some((w) => holdsRow(w.navigationTree ?? w.tree, activeKey) || holdsWorkspace(w, selected))) });
  const atsBlock = m.ats && m.ats.length > 0 ? <AtsSidebarSessions rows={m.ats} reg={reg} hover={hover} activeKey={activeKey} go={go} onRowMenu={onRowMenu} /> : null;
  const renderRepo = (tree: RepoTree) => <RepoSection key={tree.key} tree={tree} reg={reg} hover={hover} activeKey={activeKey} go={go} onRowMenu={onRowMenu} selected={selected} conversations={repoConversations(tree.key)} renderConversation={renderConversation} {...arrange} {...actions} onSelectWorkspace={onSelectWorkspace} />;
  const repos = m.projectSections ? m.projectSections.map(({ key, name, items }) => name ? (
    <div key={key} role="group" aria-label={name} className="mt-3 min-w-0">
      <h3 title={name} className="truncate px-2 text-label font-semibold text-ink-2">{name}</h3>
      <div className="ml-2 border-l sidebar-guide pl-1">{items.map(renderRepo)}</div>
    </div>
  ) : renderRepo(items[0])) : m.repos.map(renderRepo);
  if (flat) return <>{atsBlock}{repos}</>;
  return (
    <SidebarGroup className="mt-3" heading={
      <div className="group/sec flex items-center gap-1 px-2 pb-0.5">
        <button type="button" aria-expanded={!folded} onClick={toggle} className="relative z-10 flex min-h-7 min-w-0 flex-1 items-center gap-1.5 whitespace-nowrap text-left [@media(pointer:coarse)]:min-h-11">
          <span aria-hidden className={cx("size-1.5 shrink-0 rounded-full", online ? "bg-green" : "bg-line-strong")} />
          <span className={cx("min-w-0 truncate text-[12.5px] font-semibold", online ? "text-ink" : "text-ink-3")}>{machineWithHub(m.machine.id, machines)}</span>
          <span className="sr-only">{online ? t("sidebar.online") : neverConnected(m.machine) ? t("sidebar.not_connected_yet") : t("sidebar.offline")}</span>
          <SidebarFoldChevron open={!folded} className="shrink-0 text-ink-3 transition-transform" />
        </button>
        {!online ? (
          <span className="shrink-0 text-[10.5px] whitespace-nowrap text-ink-3">{neverConnected(m.machine) ? t("sidebar.not_connected_yet") : t("sidebar.offline")}</span>
        ) : (
          <SessionTally sessions={m.sessions} folded={folded} />
        )}
        <HiddenConversationUnread conversations={machineConversations} show={folded} />
        <FoldChevron folded={folded} toggle={toggle} />
      </div>
      }>
      <Collapse open={!folded} sidebarFold unclipped>
        <div className="flex flex-col gap-px" inert={folded || undefined}>
          {atsBlock}
          {repos}
        </div>
      </Collapse>
    </SidebarGroup>
  );
}

/** One repository on one machine ("By repo"): its working trees under it, the main checkout marked and first. Its Agent
 *  rows name neither the repository nor the tree: the headings above them do (DESIGN_SYSTEM 3.4). */
function RepoSection({ tree, reg, hover, activeKey, go, onRowMenu, selected, conversations, renderConversation, arrangeConversationDown, preloadConversationArrange, ...actions }: { tree: RepoTree; reg: RegFn; hover: (k: string | null) => void; activeKey: string; go: GoFn; onRowMenu: RowMenuFn; selected?: string; conversations?: readonly Session[]; renderConversation?: (s: Session) => React.ReactElement } & WorkspaceTreeActions & ConversationArrangeProps) {
  const [folded, toggle] = useFolded(tree.key, false, { holds: holdsConversation(conversations, activeKey) || tree.worktrees.some((w) => holdsRow(w.navigationTree ?? w.tree, activeKey) || holdsWorkspace(w, selected)) });
  const row = (s: Session) => {
    const key = rowKey(s);
    return <SessionRow key={key} s={s} k={key} reg={reg} hover={hover} active={activeKey === key} to={{ name: "session", mid: s.machine_id, sid: s.session_id }} go={go} onMenu={onRowMenu} />;
  };
  // A lone main checkout, or a lone tree named like its repository, needs no extra level. A host's workspace drawn so
  // gives the heading its marks and its menu, as a space's heading has them By project.
  const flat = !showsWorktreeLevel(tree);
  const name = tree.name || t("sidebar.other");
  const lone = flat ? tree.worktrees[0]! : undefined;
  const target = lone?.target && actions.onWorkspaceMenu ? lone.target : undefined;
  const unread = <HiddenConversationUnread conversations={conversations} show={folded} />;
  const right = <>{target ? <span className={cx(MENU_HIDES, MENU_TOUCH_ROOM)}>{unread}</span> : unread}{target && <HeadingMenuButton label={t("workspace-tree.actions", { name })} onOpen={(el) => actions.onWorkspaceMenu!(target, el)} />}</>;
  const conversationRows = conversations?.length && renderConversation ? (
    <div data-code-project-chats={tree.key} {...conversationArrangeProps({ arrangeConversationDown, preloadConversationArrange })} className={cx("flex flex-col gap-px", !flat && "ml-2 mt-1 border-l sidebar-guide pl-2")}>
      <WindowedRows items={conversations} holds={(c) => activeKey === `j:${c.session_id}`} render={renderConversation} />
    </div>
  ) : null;
  return (
    <Section
      title={
        <span className="flex min-w-0 items-center gap-1.5">
          <Icon name="folder" size={12} stroke={2} className="shrink-0 text-ink-3" />
          <span className="truncate">{name}</span>
          {lone?.workspace && <SpaceMarks pinned={workspacePin(lone.workspace) !== undefined} muted={false} />}
          {lone?.workspace?.available === false && <span title={t("workspace-tree.unavailable")} className="shrink-0 text-ink-3"><Icon name="warning" size={11} /><span className="sr-only">{t("workspace-tree.unavailable")}</span></span>}
        </span>
      }
      folded={folded}
      onToggle={toggle}
      onMenu={target && ((at, el) => actions.onWorkspaceMenu!(target, el, at))}
      right={right}
    >
      {flat ? <WindowedRows items={lone!.sessions} holds={(s) => rowKey(s) === activeKey} render={row} /> : tree.worktrees.map((w) => <RepoWorktreeRows key={w.key} w={w} repo={tree.name} row={row} activeKey={activeKey} go={go} selected={selected} {...actions} />)}
      {conversationRows}
    </Section>
  );
}

/** Unplaced Assistant conversations stay in the lens, with the same row renderer and a link to every chat. */
export function OtherConversationsSection({ conversations, renderConversation, activeKey, arrangeConversationDown, preloadConversationArrange }: { conversations: readonly Session[]; renderConversation: (s: Session) => React.ReactElement; activeKey: string } & ConversationArrangeProps) {
  const [folded, toggle] = useFolded("code-projects-other", false, { holds: conversations.some((c) => activeKey === `j:${c.session_id}`) });
  if (!conversations.length) return null;
  const count = <HiddenConversationUnread conversations={conversations} show={folded} />;
  return (
    <Section
      title={<span className="flex min-w-0 items-center gap-1.5"><Icon name="chat" size={12} stroke={2} className="shrink-0 text-ink-3" /><span className="truncate">{t("sidebar.code_project_other")}</span></span>}
      folded={folded}
      onToggle={toggle}
      right={<span className="flex items-center gap-1">{count}<InfoTip name={t("sidebar.code_project_other")} text={t("sidebar.code_project_other_help")} /></span>}
    >
      <div data-code-project-other {...conversationArrangeProps({ arrangeConversationDown, preloadConversationArrange })}>
        <WindowedRows items={conversations} holds={(c) => activeKey === `j:${c.session_id}`} render={renderConversation} />
      </div>
    </Section>
  );
}

/** One working tree's agents under its own folding row: the main checkout wears a home mark, and only a known non-main
 *  worktree names its kind. Catalog folders and unknown `is_main` stay unmarked; legacy paths keep their inference.
 *  Orca child worktrees have their own remembered, initially expanded chip after the parent's agents. */
function RepoWorktreeRows({ w, repo, row, activeKey, go, selected, ...actions }: { w: RepoWorktree; repo: string; row: (s: Session) => React.ReactElement; activeKey: string; go: GoFn; selected?: string } & WorkspaceTreeActions) {
  const [folded, toggle] = useFolded(w.key, w.sessions.length === 0 && w.children.length === 0, { follow: true, holds: holdsRow(w.navigationTree ?? w.tree, activeKey) || w.children.some((child) => holdsWorkspace(child, selected)) });
  const descendants = w.navigationTree ? w.children.flatMap((c) => c.navigationTree ?? c.tree) : w.tree.slice(w.sessions.length);
  const [childrenFolded, toggleChildren] = useFolded(`${w.key}/children`, false, { holds: holdsRow(descendants, activeKey) || w.children.some((child) => holdsWorkspace(child, selected)) });
  const selectedRow = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const row = selectedRow.current;
    if (selected !== w.key || !row || row.closest("[inert]") || !row.getClientRects().length) return;
    row.scrollIntoView?.({ block: "nearest" });
  }, [selected, w.key]);
  const mutes = useStore((st) => st.mutes);
  const heldOrder = useHeldSeenOrder();
  const running = w.sessions.filter((s) => !isQuiet(s, mutes, heldOrder)).length;
  const title = [w.workspace?.project_group_name, w.workspace?.project_name, w.name, w.branch, w.path, w.workspace?.source].filter(Boolean).join(" · ");
  const label = <><span className="min-w-0 truncate">{w.name}</span>{w.workspace?.project_name && w.workspace.project_name !== repo && <span className="min-w-0 max-w-24 truncate text-ink-3">{w.workspace.project_name}</span>}</>;
  const showWorktreeKind = !w.main && (!w.workspace || (w.workspace.is_main === false && w.workspace.workspace_kind !== "folder" && w.workspace.workspace_kind !== "folder-workspace"));
  return (
    <div ref={selectedRow} className="mt-px" data-workspace-key={w.workspace ? w.key : undefined}>
      <div className={cx("group/sec relative z-10 flex w-full min-w-0 items-center gap-1.5 whitespace-nowrap rounded-control py-1 pl-3 pr-2 text-left text-[11.5px] text-ink-2 hover:bg-hover", selected === w.key && "bg-hover")} {...(w.target && actions.onWorkspaceMenu ? contextMenuProps((at, anchor) => actions.onWorkspaceMenu!(w.target!, anchor, at)) : {})}>
        <button type="button" aria-label={t("workspace-tree.disclosure", { name: w.name })} aria-expanded={!folded} onClick={toggle} className="touch-hit relative flex min-h-7 shrink-0 items-center [@media(pointer:coarse)]:min-h-11">
          <SidebarFoldChevron open={!folded} size={9} className="shrink-0 text-ink-3 opacity-80 transition-transform" />
        </button>
        {w.main ? <Icon name="home" size={11} stroke={2} className="shrink-0 text-ink-3" /> : showWorktreeKind ? (
          <span className="flex shrink-0 items-center gap-1 text-ink-3">
            <Icon name="branch" size={11} stroke={2} className="shrink-0" />
            <span>{t("workspace-tree.worktree_kind")}</span>
          </span>
        ) : null}
        <SpaceMarks pinned={workspacePin(w.workspace) !== undefined} muted={false} />
        <button type="button" title={title} aria-pressed={selected === w.key} aria-expanded={!folded} onClick={() => { if (w.target) actions.onSelectWorkspace?.(w.target); toggle(); }} className="flex min-h-7 min-w-0 flex-1 items-center gap-1.5 text-left hover:text-ink [@media(pointer:coarse)]:min-h-11">{label}</button>
        {w.workspace?.available === false && <Icon name="warning" size={11} className="shrink-0 text-ink-3" aria-label={t("workspace-tree.unavailable")} />}
        <span className="ml-auto shrink-0 text-[10.5px] text-ink-3 tabular-nums">{running > 0 ? t("sidebar.worktree_agents", { count: w.sessions.length }) : t("sidebar.idle")}</span>
        {w.target && actions.onWorkspaceMenu && <button type="button" data-row-menu aria-label={t("workspace-tree.actions", { name: w.name })} aria-haspopup="menu" onClick={(e) => actions.onWorkspaceMenu!(w.target!, e.currentTarget)} className="touch-hit relative flex size-5 shrink-0 items-center justify-center rounded-control text-ink-3 hover:bg-hover-2 focus-visible:text-ink [@media(hover:none)]:size-8"><Icon name="more" size={12} /></button>}
      </div>
      <Collapse open={!folded} sidebarFold>
        <div inert={folded || undefined}>
          <div className="flex flex-col gap-px pl-2"><WindowedRows items={w.sessions} holds={(s) => rowKey(s) === activeKey} render={row} /></div>
          {w.children.length > 0 && (
            <>
              <RepoChildToggle count={w.children.length} counts={w.childStates} folded={childrenFolded} onToggle={toggleChildren} />
              <Collapse open={!childrenFolded} sidebarFold>
                <div className="ml-3.5 flex w-[calc(100%-0.875rem)] flex-col gap-px" inert={childrenFolded || undefined}>
                  {w.children.map((c) => <RepoWorktreeRows key={c.key} w={c} repo={repo} row={row} activeKey={activeKey} go={go} selected={selected} {...actions} />)}
                </div>
              </Collapse>
            </>
          )}
        </div>
      </Collapse>
    </div>
  );
}

/** Orca's child-workspace chip: one status per direct child, summarized from that child's whole subtree. */
function RepoChildToggle({ count, counts, folded, onToggle }: { count: number; counts: ChildStates; folded: boolean; onToggle: () => void }) {
  const descriptionId = useId();
  const parts = (["needs_you", "working", "done"] as const).filter((k) => counts[k] > 0);
  const description = parts.map((k) => stateCount(k, counts[k])).join(t("sidebar.list_separator"));
  const action = t(folded ? "sidebar.show_child_workspaces" : "sidebar.hide_child_workspaces", { count });
  return (
    <div className="@container relative mt-1 flex min-w-0 justify-start pl-7">
      <button
        type="button"
        aria-expanded={!folded}
        aria-label={action}
        aria-describedby={description ? descriptionId : undefined}
        title={description ? `${action}\n${description}` : action}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onToggle();
        }}
        className="relative z-10 flex min-h-4 max-w-full items-center whitespace-nowrap rounded-[4px] border border-line bg-surface px-0.5 text-[10px] leading-none text-ink-3 shadow-hairline transition-colors hover:bg-hover hover:text-ink-2 focus-visible:bg-hover focus-visible:ring-2 focus-visible:ring-canvas"
      >
        <span className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-x-1 gap-y-0.5 py-0.5">
          <span className="inline-flex shrink-0 items-center gap-1">
            <Icon name="workflow" size={10} stroke={2.2} className="shrink-0" />
            <span className={cx("tabular-nums", parts.length > 0 && "hidden @min-[13rem]:inline")}>{t("sidebar.child_worktree_count", { count })}</span>
            {parts.length > 0 && <span className="tabular-nums @min-[13rem]:hidden">{count}</span>}
          </span>
          <span className="inline-flex min-w-0 max-w-full items-center gap-0.5">
            {parts.length > 0 && (
              <span className="inline-flex min-w-0 flex-wrap items-center gap-0.5 border-l border-line pl-1 text-ink-3 @max-[13rem]:pl-0.5">
                {parts.map((k) => (
                  <span key={k} aria-hidden className="inline-flex shrink-0 items-center gap-0.5 tabular-nums @max-[13rem]:gap-0">
                    <StatusMark state={k === "done" ? "unread" : k} size="sm" label={false} />
                    {counts[k]}
                  </span>
                ))}
              </span>
            )}
            <SidebarFoldChevron open={!folded} className="size-2.5 shrink-0 text-ink-3 transition-transform motion-reduce:transition-none" />
          </span>
        </span>
      </button>
      {description && <span id={descriptionId} className="sr-only">{description}</span>}
    </div>
  );
}
