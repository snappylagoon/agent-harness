import { useSyncExternalStore } from "react";

import { SortMode } from "./Grouping";

// The session list's sort mode, kept in the browser storage of this window like the app's other options (`settings/Flags.ts`). Default: Recent. Storage can be missing, so reads and writes are guarded.

const STORAGE_KEY = "agent-harness-app.session-sort";
const listeners = new Set<() => void>();
let snapshot: SortMode | null = null;

/** The other mode: the one pure transition of the toggle. */
export const toggleSort = (mode: SortMode): SortMode => (mode === SortMode.Smart ? SortMode.Recent : SortMode.Smart);

function current(): SortMode {
  if (snapshot === null) {
    try {
      snapshot = window.localStorage.getItem(STORAGE_KEY) === SortMode.Smart ? SortMode.Smart : SortMode.Recent;
    } catch {
      snapshot = SortMode.Recent;
    }
  }
  return snapshot;
}

export function setSortMode(mode: SortMode): void {
  snapshot = mode;
  try {
    window.localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    // Not stored: the choice holds until the window closes.
  }
  listeners.forEach((listener) => listener());
}

/** Forget what is in memory (the tests, which swap the storage under it). */
export function resetSortMode(): void {
  snapshot = null;
  listeners.forEach((listener) => listener());
}

export function useSortMode(): SortMode {
  return useSyncExternalStore((notify) => (listeners.add(notify), () => listeners.delete(notify)), current, current);
}
