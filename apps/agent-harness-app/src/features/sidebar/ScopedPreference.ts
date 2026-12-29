import { useSyncExternalStore } from "react";

const listeners = new Set<() => void>();
const fallback = new Map<string, string>();

function subscribe(notify: () => void) {
  listeners.add(notify);
  window.addEventListener("storage", notify);
  return () => {
    listeners.delete(notify);
    window.removeEventListener("storage", notify);
  };
}

export function readPreference(key: string): string | null {
  try {
    return fallback.get(key) ?? window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Keeps the value in memory when storage refuses it. */
export function writePreference(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
    fallback.delete(key);
  } catch {
    fallback.set(key, value);
  }
  listeners.forEach((notify) => notify());
}

export function usePreference(key: string): string | null {
  return useSyncExternalStore(subscribe, () => readPreference(key));
}
