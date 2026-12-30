import { useSyncExternalStore } from "react";

export const COLLAPSED_KEY = "xiumi.dispatchTheater.collapsed";

const listeners = new Set<() => void>();
let unsaved: boolean | undefined; // the choice, while the storage does not take it

export function theaterCollapsed(): boolean {
  if (unsaved !== undefined) return unsaved;
  try {
    return localStorage.getItem(COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
}

export function setTheaterCollapsed(collapsed: boolean) {
  try {
    if (collapsed) localStorage.setItem(COLLAPSED_KEY, "1");
    else localStorage.removeItem(COLLAPSED_KEY);
    unsaved = undefined;
  } catch {
    unsaved = collapsed;
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  // another tab's choice
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === COLLAPSED_KEY) listener();
  };
  listeners.add(listener);
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export const useTheaterCollapsed = () => useSyncExternalStore(subscribe, theaterCollapsed, () => false);
