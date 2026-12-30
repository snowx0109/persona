import { t } from "../../i18n";
import type { AgentRole, PauseReason, QueuedWork, TheaterAgent } from "./types";

const ROLE_KEY: Record<Exclude<AgentRole, "other">, string> = {
  review: "xiumi-theater.role_review",
  build: "xiumi-theater.role_build",
  test: "xiumi-theater.role_test",
};
const DOING_KEY: Record<AgentRole, string> = {
  review: "xiumi-theater.doing_review",
  build: "xiumi-theater.doing_build",
  test: "xiumi-theater.doing_test",
  other: "xiumi-theater.doing_other",
};
const PAUSE_KEY: Record<PauseReason, string> = {
  agent: "xiumi-theater.wait_agent",
  external: "xiumi-theater.wait_external",
  retry: "xiumi-theater.wait_retry",
  background: "xiumi-theater.wait_background",
};
/** How long after it stopped an Agent has its eyes open, ready for the next task. */
const READY_MS = 10 * 60_000;

export const roleWord = (role: AgentRole) => (role === "other" ? "" : t(ROLE_KEY[role]));

export const justStopped = (agent: TheaterAgent, now: number) => now - agent.at < READY_MS;

/** Its model or engine, and what it was sent to do. */
export const whoLine = (agent: TheaterAgent) => [agent.name, roleWord(agent.role)].filter(Boolean).join(" · ");

/** What it does now; with `named` also on which task. */
export function statusLine(agent: TheaterAgent, now: number, named = true): string {
  const job = named && agent.job;
  if (agent.state === "waiting") return t("xiumi-theater.hand_up");
  if (agent.state === "standby") return t(justStopped(agent, now) ? "xiumi-theater.ready" : "xiumi-theater.rest");
  if (agent.pause) return [t(PAUSE_KEY[agent.pause.reason]), agent.pause.line || job].filter(Boolean).join(" · ");
  return job ? `${t(DOING_KEY[agent.role])} · ${job}` : t(DOING_KEY[agent.role]);
}

export function reasonWord(work: QueuedWork): string {
  switch (work.reason) {
    case "starting": return t("xiumi-theater.queue_starting");
    case "after": return t("xiumi-theater.queue_after", { title: work.after ?? "" });
    case "queued": return t("xiumi-theater.queue_queued");
    case "failed": return t("xiumi-theater.queue_failed");
    case "idle": return t("xiumi-theater.queue_idle");
  }
}
