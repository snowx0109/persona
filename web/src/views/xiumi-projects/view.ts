// What the tabs and the four layouts share: the rows on screen, the names around them and what can be done to a task.
import { createContext, useContext } from "react";
import type { CoreTaskPhase, TaskDetailsResponse, TaskSummary } from "../../features/tasks";
import type { Row } from "./model";
import type { Span } from "./schedule";
import type { ProjectsState, TaskMeta, ViewPrefs } from "./types";

export interface View {
  state: ProjectsState;
  prefs: ViewPrefs;
  /** Every task read, for parents outside the shown rows. */
  tasks: ReadonlyMap<string, TaskSummary>;
  details: ReadonlyMap<string, TaskDetailsResponse>;
  today: string;
  readOnly: boolean;
  machineName: (id: string) => string;
  span: (row: Pick<Row, "task" | "meta">) => Span;
  open: (task: TaskSummary) => void;
  move: (task: TaskSummary, to: CoreTaskPhase) => void;
  file: (id: string, project: string) => void;
  schedule: (id: string, edit: TaskMeta) => void;
  editDates: (row: Row) => void;
  /** Opens the workflow templates, with this project's default to choose when one is named. */
  openWorkflows: (project?: string) => void;
}

export const ViewContext = createContext<View | null>(null);

export function useView(): View {
  const view = useContext(ViewContext);
  if (!view) throw new Error("useView outside the project page");
  return view;
}

/** What is being dragged, by the data type: the content itself cannot be read before the drop. */
export const TASK_DRAG = "application/x-persona-xiumi-task";
export const NODE_DRAG = "application/x-persona-xiumi-node";

export const carries = (e: React.DragEvent, type: string): boolean => e.dataTransfer.types.includes(type);

/** The handlers of a place a drag can end on; `over` marks it while the pointer is there. */
export function dropTarget(types: readonly string[], over: (on: boolean) => void, drop: (type: string, data: string) => void) {
  const type = (e: React.DragEvent) => types.find((x) => carries(e, x));
  return {
    onDragOver: (e: React.DragEvent) => {
      if (!type(e)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = "move";
      over(true);
    },
    onDragLeave: (e: React.DragEvent<HTMLElement>) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) over(false);
    },
    onDrop: (e: React.DragEvent) => {
      const found = type(e);
      over(false);
      if (!found) return;
      e.preventDefault();
      e.stopPropagation();
      drop(found, e.dataTransfer.getData(found));
    },
  };
}
