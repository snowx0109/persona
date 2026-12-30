// The pets: whether they are shown, which ones (this browser's own choice, all of them by default) and whether they come to
// the page's header too, and which pose they take for what the main chat is doing.
import { useSyncExternalStore } from "react";

export type PetId = "xiumi" | "guaiguai" | "xueli" | "naixi";
export type PetKind = "cat" | "dog";

/** Every pet, in the order they stand and in which they give way on a narrow header. */
export const PETS: readonly PetId[] = ["xiumi", "guaiguai", "xueli", "naixi"];
export const PET_KIND: Record<PetId, PetKind> = { xiumi: "cat", guaiguai: "cat", xueli: "dog", naixi: "dog" };

/** Whether pets are shown at all; only "off" is stored. */
export const XIUMI_PET_KEY = "persona.xiumi-pet";
/** Which ones, as a JSON list; nothing is stored while it is all of them. */
export const XIUMI_PETS_KEY = "persona.xiumi-pets";
/** Whether they are on the page's header as well as at home in the dispatch theater; only "on" is stored. */
export const XIUMI_PET_HEADER_KEY = "persona.xiumi-pet-header";
const OFF = "off";
const ON = "on";

let fallback = true;
let unsavedHeader: boolean | undefined; // the choice of a browser that did not store it, over what it has stored
let unsaved: string | null | undefined; // the list of a browser that stores nothing
let read: { text: string | null; pets: readonly PetId[] } = { text: null, pets: PETS };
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

export function xiumiPetInHeader(): boolean {
  if (unsavedHeader !== undefined) return unsavedHeader;
  try {
    return localStorage.getItem(XIUMI_PET_HEADER_KEY) === ON;
  } catch {
    return false;
  }
}

export function setXiumiPetInHeader(shown: boolean) {
  unsavedHeader = undefined;
  try {
    if (shown) localStorage.setItem(XIUMI_PET_HEADER_KEY, ON);
    else localStorage.removeItem(XIUMI_PET_HEADER_KEY);
  } catch {
    unsavedHeader = shown; // until the page is reloaded
  }
  notify();
}

/** A list with no pet in it that is known says nothing about them, so it is all of them. */
function parsePets(text: string | null): readonly PetId[] {
  if (text === null) return PETS;
  try {
    const list: unknown = JSON.parse(text);
    const pets = Array.isArray(list) ? PETS.filter((pet) => list.includes(pet)) : [];
    return pets.length ? pets : PETS;
  } catch {
    return PETS;
  }
}

/** The pets chosen, never none, in the order of PETS; the same list until the choice changes. */
export function chosenPets(): readonly PetId[] {
  let text = unsaved ?? null;
  if (unsaved === undefined) {
    try {
      text = localStorage.getItem(XIUMI_PETS_KEY);
    } catch {
      // Not readable: all of them.
    }
  }
  if (text !== read.text) read = { text, pets: parsePets(text) };
  return read.pets;
}

/** Adds `pet` or takes it away. Taking the last one away turns the pets off instead and keeps it chosen, so that turning
 *  them on again brings it back. */
export function togglePet(pet: PetId) {
  const chosen = chosenPets();
  const next = PETS.filter((other) => (other === pet) !== chosen.includes(other));
  if (!next.length) return setXiumiPetShown(false);
  const text = next.length === PETS.length ? null : JSON.stringify(next);
  try {
    if (text === null) localStorage.removeItem(XIUMI_PETS_KEY);
    else localStorage.setItem(XIUMI_PETS_KEY, text);
    unsaved = undefined;
  } catch {
    unsaved = text;
  }
  notify();
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key !== null && e.key !== XIUMI_PET_KEY && e.key !== XIUMI_PETS_KEY && e.key !== XIUMI_PET_HEADER_KEY) return;
    // another tab's choice is in the storage
    if (e.key === null || e.key === XIUMI_PET_KEY) fallback = true;
    if (e.key === null || e.key === XIUMI_PETS_KEY) unsaved = undefined;
    if (e.key === null || e.key === XIUMI_PET_HEADER_KEY) unsavedHeader = undefined;
    notify();
  });
}

export const useXiumiPetShown = () => useSyncExternalStore(subscribe, xiumiPetShown, () => true);
export const useXiumiPetInHeader = () => useSyncExternalStore(subscribe, xiumiPetInHeader, () => false);
export const useChosenPets = () => useSyncExternalStore(subscribe, chosenPets, () => PETS);

/** What a pet is about: `sit` looks at the user, and `play` is everything it does while nothing goes on. */
export type PetMood = "work" | "stretch" | "sit" | "play";
/** The poses every pet has; `greet` is nose to nose with another. */
export type SharedPose = Exclude<PetMood, "play"> | "sleep" | "idle" | "walk" | "crouch" | "pounce" | "nap" | "greet";
/** Those of each kind: a cat washes, bats at a feather and taps a nose that comes too close, a dog gives its paw, chews a
 *  bone and lies watching over others. */
export interface PosesOf {
  cat: SharedPose | "groom" | "reach" | "tap";
  dog: SharedPose | "wave" | "chew" | "lie";
}
/** How it is drawn. */
export type PetPose = PosesOf[PetKind];

/** How long the stretch after a finished reply lasts. */
export const STRETCH_MS = 2600;
/** How long it looks at the user for something new that waits, before it goes back to playing. */
export const LOOK_MS = 15_000;
/** What starts waiting this soon after the pets came is the page still loading what waited before. */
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

/** What the pets know of the main chat's turn. */
export interface PetTurn {
  chat: string | undefined;
  working: boolean;
  /** The chat rests on a finished reply. */
  replied: boolean;
}
