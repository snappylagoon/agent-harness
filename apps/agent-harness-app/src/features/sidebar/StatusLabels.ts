import { useSyncExternalStore } from "react";

// Preserve the label visibility that previously came with Smart sort.
const STORAGE_KEY = "agent-harness-app.session-sort";
const listeners = new Set<() => void>();
let snapshot: boolean | null = null;

function current(): boolean {
  if (snapshot === null) {
    try {
      snapshot = window.localStorage.getItem(STORAGE_KEY) === "smart";
    } catch {
      snapshot = false;
    }
  }
  return snapshot;
}

export function setStatusLabels(visible: boolean): void {
  snapshot = visible;
  try {
    window.localStorage.setItem(STORAGE_KEY, visible ? "smart" : "recent");
  } catch {
  }
  listeners.forEach((listener) => listener());
}

export function resetStatusLabels(): void {
  snapshot = null;
  listeners.forEach((listener) => listener());
}

export function useStatusLabels(): boolean {
  return useSyncExternalStore((notify) => (listeners.add(notify), () => listeners.delete(notify)), current, current);
}
