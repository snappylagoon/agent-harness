import { useSyncExternalStore } from "react";

const active = new Map<string, number>();
const listeners = new Set<() => void>();

const notify = (): void => {
  for (const listener of [...listeners]) listener();
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export function beginManualCompaction(sessionId: string): () => void {
  active.set(sessionId, (active.get(sessionId) ?? 0) + 1);
  notify();
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    const next = (active.get(sessionId) ?? 1) - 1;
    if (next <= 0) active.delete(sessionId);
    else active.set(sessionId, next);
    notify();
  };
}

export function isManuallyCompacting(sessionId: string | null): boolean {
  return sessionId !== null && (active.get(sessionId) ?? 0) > 0;
}

export function useManualCompacting(sessionId: string | null): boolean {
  return useSyncExternalStore(subscribe, () => isManuallyCompacting(sessionId), () => false);
}
