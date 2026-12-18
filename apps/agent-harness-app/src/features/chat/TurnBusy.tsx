import { useEffect, useSyncExternalStore } from "react";

// Whether a turn runs in a session, kept outside the cards. The last card of a timeline writes it; the buttons of the older cards read it. An older card
// then needs no new render when a send, a stop or an answer flips `busy` (TurnCard.tsx compares `busy` only for the last card).

const busyOf = new Map<string, boolean>();
const listeners = new Set<() => void>();

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Write the busy state of a session. Listeners run only when the value changes. */
export function setSessionBusy(sessionId: string, busy: boolean): void {
  if ((busyOf.get(sessionId) ?? false) === busy) return;
  busyOf.set(sessionId, busy);
  for (const listener of [...listeners]) listener();
}

/** The last card keeps the store true. */
export function usePublishBusy(sessionId: string, isLast: boolean, busy: boolean): void {
  useEffect(() => {
    if (isLast) setSessionBusy(sessionId, busy);
  }, [sessionId, isLast, busy]);
}

/** The busy state for a button of a card: the card's own prop when it is the last card, the store when it is an older card (`fallback` before the store has a value). */
export function useRowBusy(sessionId: string, isLast: boolean, fallback: boolean): boolean {
  const stored = useSyncExternalStore(subscribe, () => busyOf.get(sessionId));
  return isLast ? fallback : (stored ?? fallback);
}

/** Test seam: forget all values. */
export function resetSessionBusy(): void {
  busyOf.clear();
}
