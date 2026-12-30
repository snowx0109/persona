import { formatDate, t } from "../../i18n";

const REASONS = ["offline", "gone", "no_repo", "no_folder", "outdated", "not_started", "not_recorded", "too_long", "timeout"] as const;

/** Why the hub could not read a part of a task's delivery. */
export function reasonText(reason: string | undefined): string {
  return t(`xiumi-projects.delivery_why_${REASONS.find((r) => r === reason) ?? "unavailable"}`);
}

/** A moment on the timeline, to the minute. */
export const clock = (iso: string): string => formatDate(iso, { dateStyle: "short", timeStyle: "short" });
