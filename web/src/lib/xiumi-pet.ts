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

/** What the cat is about: `sit` looks at the user, and `play` is everything it does while nothing goes on. */
export type PetMood = "work" | "stretch" | "sit" | "play";
/** How it is drawn. */
export type PetPose = Exclude<PetMood, "play"> | "sleep" | "idle" | "walk" | "groom" | "crouch" | "pounce" | "reach" | "nap";

/** How long the stretch after a finished reply lasts. */
export const STRETCH_MS = 2600;
/** How long it looks at the user for something new that waits, before it goes back to playing. */
export const LOOK_MS = 15_000;
/** What starts waiting this soon after the cat came is the page still loading what waited before. */
export const SETTLE_MS = 8_000;

export interface PetState {
  /** The main chat is thinking, using tools or writing. */
  working: boolean;
  /** Something new waits for the user and it has not looked at them for LOOK_MS yet. */
  looking: boolean;
  /** A reply finished less than STRETCH_MS ago. */
  stretching: boolean;
}

/** A turn under way comes first, then its stretch; the look at the user waits for both. */
export function petMood({ working, looking, stretching }: PetState): PetMood {
  if (working) return "work";
  if (stretching) return "stretch";
  return looking ? "sit" : "play";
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
