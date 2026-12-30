// The open task's part of the page's address, /xiumi-projects/<project>/tasks/<task>. The app's route names the project
// alone and ignores what follows, so reading the rest here keeps it out of the code every first screen loads.
import { navigate, useRoute } from "../../lib/router";

const OPEN = /\/xiumi-projects\/[^/]+\/tasks\/([^/]+)\/?$/;

export const taskAddress = (place: string, task: string): string => `/xiumi-projects/${encodeURIComponent(place)}/tasks/${encodeURIComponent(task)}`;

export const openTask = (place: string, task: string): void => navigate(taskAddress(place, task));

/** The task the address names; Back, Forward and every link change it. */
export function useOpenTask(): string | undefined {
  useRoute(); // draws again whenever the address changes
  const found = OPEN.exec(location.pathname)?.[1];
  try {
    return found && decodeURIComponent(found);
  } catch {
    return undefined; // a broken escape names no task
  }
}
