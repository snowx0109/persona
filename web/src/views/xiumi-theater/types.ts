import type { Interaction, Session } from "../../lib/types";

/** A desk an Agent works at, by its name in the drawing. */
export type DeskId = "desk1" | "desk2" | "desk3";
/** What an Agent was sent to do, as far as its task and engine tell. */
export type AgentRole = "review" | "build" | "test" | "other";
export type AgentState = "waiting" | "working" | "standby";
/** What an Agent between two rounds waits for: never the user, whom `waiting` is for. */
export type PauseReason = "agent" | "external" | "retry" | "background";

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
  /** With `working`: its turn has ended and something other than the user brings it back; `line`, in its own words. */
  pause?: { reason: PauseReason; line?: string };
  /** When it came into this state (ms). */
  at: number;
}

/** Where a click on something that waits goes (targets.ts). `tray`: the conversation's own Needs you list, or without one
 *  the conversation that raised it. */
export type Target =
  | { kind: "session"; session: Session }
  | { kind: "todo"; id: string; manager?: string }
  | { kind: "ask"; ask: Interaction }
  | { kind: "tray"; conversation?: string; manager?: string };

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
