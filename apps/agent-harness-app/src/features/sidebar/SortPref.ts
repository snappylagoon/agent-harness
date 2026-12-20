import { useSyncExternalStore } from "react";

import { SortMode } from "./Grouping";


const STORAGE_KEY = "agent-harness-app.session-sort";
const listeners = new Set<() => void>();
let snapshot: SortMode | null = null;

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
  }
  listeners.forEach((listener) => listener());
}

export function resetSortMode(): void {
  snapshot = null;
  listeners.forEach((listener) => listener());
}

export function useSortMode(): SortMode {
  return useSyncExternalStore((notify) => (listeners.add(notify), () => listeners.delete(notify)), current, current);
}
