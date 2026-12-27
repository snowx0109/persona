// The pet cat in the page's top right corner: whether it is shown (this browser's own choice, on by default) and which
// pose it takes for what the main chat is doing.
import { useSyncExternalStore } from "react";

export const XIUMI_PET_KEY = "persona.xiumi-pet";
const OFF = "off";

let fallback = true;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

export function xiumiPetShown(): boolean {
  try {
    return localStorage.getItem(XIUMI_PET_KEY) !== OFF && fallback;
  } catch {
    return fallback;
  }
}

export function setXiumiPetShown(shown: boolean) {
  fallback = shown;
  try {
    if (shown) localStorage.removeItem(XIUMI_PET_KEY);
    else localStorage.setItem(XIUMI_PET_KEY, OFF);
  } catch {
    // Not kept: the choice holds until the page is reloaded.
  }
  notify();
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key !== null && e.key !== XIUMI_PET_KEY) return;
    fallback = true; // another tab's choice is in the storage
    notify();
  });
}

export const useXiumiPetShown = () => useSyncExternalStore(subscribe, xiumiPetShown, () => true);

export type PetPose = "sleep" | "work" | "stretch" | "sit";

/** How long the stretch after a finished reply lasts. */
export const STRETCH_MS = 2600;

export interface PetMood {
  /** The main chat is thinking, using tools or writing. */
  working: boolean;
  /** Something waits for the user. */
  needsYou: boolean;
  /** A reply finished less than STRETCH_MS ago. */
  stretching: boolean;
}

/** A turn under way comes first: what already waits for the user stays waiting through it, and would otherwise hide that
 *  the assistant is busy. */
export function petPose({ working, needsYou, stretching }: PetMood): PetPose {
  if (working) return "work";
  if (stretching) return "stretch";
  return needsYou ? "sit" : "sleep";
}

/** Whether a turn that just stopped in the same chat ended in a reply. One that failed, was stopped or asks did not. */
export const stretchesAfter = (was: PetTurn, now: PetTurn): boolean => was.chat === now.chat && was.working && !now.working && now.replied;

/** What the pet knows of the main chat's turn. */
export interface PetTurn {
  chat: string | undefined;
  working: boolean;
  /** The chat rests on a finished reply. */
  replied: boolean;
}
