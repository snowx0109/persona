// Apart from lib/start-retry.ts: a hand-off card reads this before the rest of the catalog is in, and must not bring the
// words of failed starts with it.
import type { PlanTask } from "./feed";

/** The manager's description of the plan's current dispatch wait. */
export function taskPlacementWait(task?: PlanTask): string | undefined {
  const q = task?.queue;
  return q?.key === "pending_placement" || q?.key === "machine_reconnect" && !q.claimed ? q.reason : undefined;
}
