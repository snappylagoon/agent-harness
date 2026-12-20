import { useEffect, useSyncExternalStore } from "react";


const busyOf = new Map<string, boolean>();
const listeners = new Set<() => void>();

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function setSessionBusy(sessionId: string, busy: boolean): void {
  if ((busyOf.get(sessionId) ?? false) === busy) return;
  busyOf.set(sessionId, busy);
  for (const listener of [...listeners]) listener();
}

export function usePublishBusy(sessionId: string, isLast: boolean, busy: boolean): void {
  useEffect(() => {
    if (isLast) setSessionBusy(sessionId, busy);
  }, [sessionId, isLast, busy]);
}

export function useRowBusy(sessionId: string, isLast: boolean, fallback: boolean): boolean {
  const stored = useSyncExternalStore(subscribe, () => busyOf.get(sessionId));
  return isLast ? fallback : (stored ?? fallback);
}

export function resetSessionBusy(): void {
  busyOf.clear();
}
