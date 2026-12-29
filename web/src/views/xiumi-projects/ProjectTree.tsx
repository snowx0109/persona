// The project folders beside the page: nested folders, each project's progress, and the places to drop a task on.
import { useState } from "react";
import { t } from "../../i18n";
import { href, onLinkClick } from "../../lib/router";
import { Button, cx, IconButton, Menu, toast, useMenu, type MenuItem } from "../../ui/atoms";
import { askConfirm } from "../../ui/confirm";
import { Icon } from "../../ui/icons";
import { createFolder, createProject, deleteFolder, editFolder, editProject, placeOf, projectsError, setPrefs, titleOfProject } from "./api";
import { byOrder, isWithin, treeOf, type Progress, type TreeFolder } from "./model";
import { NameField } from "./NameField";
import { ProgressBar } from "./parts";
import { ALL, NO_PROJECT, UNFILED, type Folder, type Project } from "./types";
import { dropTarget, NODE_DRAG, TASK_DRAG, useView } from "./view";

export interface TreeCounts {
  progress: ReadonlyMap<string, Progress>;
  all: Progress;
  unfiled: Progress;
}

/** What is being named: a new item in a folder ("": the top), or an existing one. */
type Naming = { kind: "new-folder"; parent: string } | { kind: "new-project"; parent: string } | { kind: "folder"; id: string } | { kind: "project"; id: string } | null;

const attempt = (work: Promise<unknown>) => void work.catch((e: unknown) => toast(projectsError(e), "error"));

export function ProjectTree({ place, counts, onOpen }: { place: string; counts: TreeCounts; onOpen: (place: string) => void }) {
  const view = useView();
  const { state, prefs, readOnly } = view;
  const [naming, setNaming] = useState<Naming>(null);
  const [over, setOver] = useState("");
  const menu = useMenu();
  const [menuOf, setMenuOf] = useState<{ folder?: Folder; project?: Project }>({});
  const tree = treeOf(state, Boolean(prefs.show_archived));
  const folded = new Set(prefs.collapsed);

  const fold = (id: string) => setPrefs({ collapsed: folded.has(id) ? [...folded].filter((x) => x !== id) : [...folded, id] });
  const unfold = (id: string) => {
    if (folded.has(id)) fold(id);
  };
  const add = (kind: "new-folder" | "new-project", parent: string) => {
    unfold(parent);
    setNaming({ kind, parent });
  };
  const commit = (name: string) => {
    const now = naming;
    setNaming(null);
    if (!now || !name) return;
    if (now.kind === "new-folder") attempt(createFolder({ name, parent_id: now.parent }));
    else if (now.kind === "new-project") attempt(createProject({ name, folder_id: now.parent }).then(onOpen));
    else if (now.kind === "folder") attempt(editFolder(now.id, { name }));
    else attempt(editProject(now.id, { name }));
  };

  /** Moves a dragged folder or project into `folder`, before `project` when it was dropped on one. */
  const moveNode = (data: string, folder: string, before?: Project) => {
    const [kind, id] = data.split(":");
    if (kind === "folder" && !before) {
      if (isWithin(state.folders, folder, id)) toast(t("xiumi-projects.error_cycle"), "error");
      else attempt(editFolder(id, { parent_id: folder }));
    }
    if (kind === "project" && id !== before?.id) {
      const siblings = state.projects.filter((p) => (p.folder_id ?? "") === folder && p.id !== id).sort(byOrder);
      attempt(editProject(id, { folder_id: folder, ...(before && { position: siblings.findIndex((p) => p.id === before.id) }) }));
    }
  };
  const drop = (key: string, project: string | undefined, folder?: string, before?: Project) =>
    readOnly
      ? {}
      : dropTarget(
          [...(project !== undefined ? [TASK_DRAG] : []), ...(folder !== undefined ? [NODE_DRAG] : [])],
          (on) => setOver((held) => (on ? key : held === key ? "" : held)),
          (type, data) => {
            if (type === TASK_DRAG && project !== undefined) view.file(data, project);
            else if (folder !== undefined) moveNode(data, folder, before);
          },
        );

  const rename = (value: string) => <NameField value={value} onCommit={commit} onCancel={() => setNaming(null)} />;
  const newRow = (parent: string) => (naming && "parent" in naming && naming.parent === parent ? <li className="xp-tree-new">{rename("")}</li> : null);

  const folderItems = (at: string, pick: (id: string) => void, without?: string): MenuItem[] => [
    { key: "top", label: t("xiumi-projects.top_level"), checked: !at, onSelect: () => pick("") },
    ...state.folders
      .filter((f) => !without || !isWithin(state.folders, f.id, without))
      .sort(byOrder)
      .map((f) => ({ key: f.id, label: f.name, checked: f.id === at, onSelect: () => pick(f.id) })),
  ];
  const step = (list: "folders" | "projects", items: readonly { id: string }[], id: string): MenuItem[] => {
    const save = (by: number) => {
      const edit = () => ({ position: Math.max(placeOf(list, id) + by, 0) });
      attempt(list === "folders" ? editFolder(id, edit) : editProject(id, edit));
    };
    const at = items.findIndex((x) => x.id === id);
    return [
      { key: "up", label: t("xiumi-projects.move_up"), icon: "arrowUp", disabled: at <= 0, onSelect: () => save(-1) },
      { key: "down", label: t("xiumi-projects.move_down"), icon: "arrowDown", disabled: at >= items.length - 1, onSelect: () => save(1) },
    ];
  };
  const folderMenu = (f: Folder): MenuItem[] => [
    { key: "new-project", label: t("xiumi-projects.new_project"), icon: "plus", onSelect: () => add("new-project", f.id) },
    { key: "new-folder", label: t("xiumi-projects.new_folder"), icon: "folder", onSelect: () => add("new-folder", f.id) },
    { key: "rename", label: t("xiumi-projects.rename"), icon: "write", divider: true, onSelect: () => setNaming({ kind: "folder", id: f.id }) },
    { key: "move", label: t("xiumi-projects.move_to_folder"), icon: "arrowRight", onSelect: () => {}, children: folderItems(f.parent_id ?? "", (id) => attempt(editFolder(f.id, { parent_id: id })), f.id) },
    ...step("folders", state.folders.filter((x) => (x.parent_id ?? "") === (f.parent_id ?? "")).sort(byOrder), f.id),
    {
      key: "delete",
      label: t("xiumi-projects.delete_folder"),
      icon: "trash",
      danger: true,
      divider: true,
      onSelect: () => {
        void askConfirm({ title: t("xiumi-projects.delete_folder_ask", { name: f.name }), message: t("xiumi-projects.delete_folder_hint"), confirmLabel: t("xiumi-projects.delete_folder"), destructive: true }).then((yes) => {
          if (yes) attempt(deleteFolder(f.id));
        });
      },
    },
  ];
  const projectMenu = (p: Project): MenuItem[] => [
    { key: "rename", label: t("xiumi-projects.rename"), icon: "write", onSelect: () => setNaming({ kind: "project", id: p.id }) },
    { key: "pin", label: t(p.pinned ? "xiumi-projects.unpin" : "xiumi-projects.pin"), icon: "pin", onSelect: () => attempt(editProject(p.id, { pinned: !p.pinned })) },
    { key: "move", label: t("xiumi-projects.move_to_folder"), icon: "arrowRight", onSelect: () => {}, children: folderItems(p.folder_id ?? "", (id) => attempt(editProject(p.id, { folder_id: id }))) },
    ...step("projects", state.projects.filter((x) => (x.folder_id ?? "") === (p.folder_id ?? "")).sort(byOrder), p.id),
    { key: "archive", label: t(p.archived_at ? "xiumi-projects.restore" : "xiumi-projects.archive"), icon: "archive", divider: true, onSelect: () => attempt(editProject(p.id, { archived: !p.archived_at })) },
  ];

  const more = (label: string, of: { folder?: Folder; project?: Project }) =>
    !readOnly && (
      <IconButton
        icon="more"
        size={24}
        className="xp-tree-more"
        label={label}
        aria-haspopup="menu"
        onClick={(e) => {
          setMenuOf(of);
          menu.open(e);
        }}
      />
    );
  const drag = (data: string) =>
    readOnly
      ? {}
      : {
          draggable: true,
          onDragStart: (e: React.DragEvent) => {
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData(NODE_DRAG, data);
          },
        };
  const link = (to: string, name: React.ReactNode, progress: Progress | undefined, bar: boolean, title: string) => (
    <a
      href={href({ name: "xiumi-projects", id: to })}
      aria-current={place === to ? "page" : undefined}
      className="xp-tree-link"
      onClick={(e) => onLinkClick(e, { name: "xiumi-projects", id: to })}
      draggable={false}
    >
      <span className="xp-tree-name">{name}</span>
      {bar && progress ? (
        <>
          <ProgressBar percent={progress.percent} label={t("xiumi-projects.progress_of", { name: title })} />
          <span className="xp-tree-count">{t("xiumi-projects.percent", { percent: progress.percent })}</span>
        </>
      ) : (
        <span className="xp-tree-count">{progress?.total ?? 0}</span>
      )}
    </a>
  );
  const projectRow = (p: Project) => (
    <li key={p.id}>
      {naming?.kind === "project" && naming.id === p.id ? (
        rename(p.name)
      ) : (
        <div className={cx("xp-tree-row", over === p.id && "xp-over", p.archived_at && "xp-archived")} {...drag(`project:${p.id}`)} {...drop(p.id, p.id, p.pinned ? undefined : (p.folder_id ?? ""), p)}>
          {link(p.id, titleOfProject(p), counts.progress.get(p.id), true, p.name)}
          {more(t("xiumi-projects.project_actions", { name: p.name }), { project: p })}
        </div>
      )}
    </li>
  );
  const folderRow = ({ folder, folders, projects }: TreeFolder) => {
    const open = !folded.has(folder.id);
    return (
      <li key={folder.id}>
        {naming?.kind === "folder" && naming.id === folder.id ? (
          rename(folder.name)
        ) : (
          <div className={cx("xp-tree-row", over === folder.id && "xp-over")} {...drag(`folder:${folder.id}`)} {...drop(folder.id, undefined, folder.id)}>
            <button type="button" className="xp-tree-folder" aria-expanded={open} onClick={() => fold(folder.id)}>
              <span className={cx("xp-chevron", open && "xp-chevron-open")}>
                <Icon name="chevronRight" size={12} />
              </span>
              <Icon name="folder" size={14} />
              <span className="xp-tree-name">{folder.name}</span>
            </button>
            {more(t("xiumi-projects.folder_actions", { name: folder.name }), { folder })}
          </div>
        )}
        {open && (
          <ul className="xp-tree-inner">
            {newRow(folder.id)}
            {folders.map(folderRow)}
            {projects.map(projectRow)}
          </ul>
        )}
      </li>
    );
  };

  const archived = state.projects.filter((p) => p.archived_at).length;
  return (
    <nav aria-label={t("xiumi-projects.nav")} className="xp-tree">
      <ul>
        <li>
          <div className="xp-tree-row">{link(ALL, t("xiumi-projects.all_tasks"), counts.all, false, "")}</div>
        </li>
        <li>
          <div className={cx("xp-tree-row", over === UNFILED && "xp-over")} {...drop(UNFILED, NO_PROJECT)}>
            {link(UNFILED, t("xiumi-projects.unfiled"), counts.unfiled, false, "")}
          </div>
        </li>
      </ul>
      {tree.pinned.length > 0 && (
        <>
          <h2 className="xp-tree-heading">{t("xiumi-projects.pinned")}</h2>
          <ul>{tree.pinned.map(projectRow)}</ul>
        </>
      )}
      <div className={cx("xp-tree-heading", over === "top" && "xp-over")} {...drop("top", undefined, "")}>
        <h2>{t("xiumi-projects.nav")}</h2>
        {!readOnly && (
          <>
            <IconButton icon="folder" size={24} label={t("xiumi-projects.new_folder")} onClick={() => add("new-folder", "")} />
            <IconButton icon="plus" size={24} label={t("xiumi-projects.new_project")} onClick={() => add("new-project", "")} />
          </>
        )}
      </div>
      <ul>
        {newRow("")}
        {tree.folders.map(folderRow)}
        {tree.projects.map(projectRow)}
      </ul>
      {!state.projects.length && !naming && (
        <div className="xp-tree-empty">
          <p>{t("xiumi-projects.empty_hint")}</p>
          {!readOnly && <Button onClick={() => add("new-project", "")}>{t("xiumi-projects.new_project")}</Button>}
        </div>
      )}
      {archived > 0 && (
        <button type="button" className="xp-tree-archived" aria-pressed={Boolean(prefs.show_archived)} onClick={() => setPrefs({ show_archived: !prefs.show_archived })}>
          {t(prefs.show_archived ? "xiumi-projects.hide_archived" : "xiumi-projects.show_archived", { count: archived })}
        </button>
      )}
      {menu.anchor && <Menu anchor={menu.anchor} align="right" onClose={menu.close} items={menuOf.folder ? folderMenu(menuOf.folder) : menuOf.project ? projectMenu(menuOf.project) : []} />}
    </nav>
  );
}
