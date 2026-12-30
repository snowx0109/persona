import type { Interaction } from "../../lib/types";

/** A desk an Agent works at, by its name in the drawing. */
export type DeskId = "core" | "dev" | "astra";
/** What an Agent was sent to do, as far as its task and engine tell. */
export type AgentRole = "review" | "build" | "test" | "other";
export type AgentState = "waiting" | "working" | "standby";

export interface TheaterAgent {
  /** The computer and session as one string. */
  key: string;
  mid: string;
  sid: string;
  /** Its model, or its engine while the model is unknown. */
  name: string;
  role: AgentRole;
  /** The title of the task it is on. */
  job: string;
  state: AgentState;
  /** When it came into this state (ms). */
  at: number;
}

/** Where a click on something that waits goes. `tray`: the conversation's own Needs you list. */
export type Target =
  | { kind: "agent"; mid: string; sid: string }
  | { kind: "todo"; id: string; manager?: string }
  | { kind: "card"; ask: Interaction }
  | { kind: "tray" };

export interface Decision {
  key: string;
  title: string;
  target: Target;
}

/** Why a task has no Agent at work yet. */
export type QueueReason = "starting" | "after" | "queued" | "failed" | "idle";

export interface QueuedWork {
  key: string;
  id: string;
  manager?: string;
  title: string;
  reason: QueueReason;
  /** The task it waits for, with `after`. */
  after?: string;
}

export interface Scene {
  /** Agents at work or waiting for the user, the most pressing first. */
  workers: TheaterAgent[];
  /** Agents with nothing to do, the latest to stop first. */
  standby: TheaterAgent[];
  queue: QueuedWork[];
  decisions: Decision[];
}
