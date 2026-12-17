import { useSyncExternalStore } from "react";

import { openSession } from "../sessions/BackButton";

// "Open this session at that turn" (a task's origin link): the chat opens and is asked to scroll to the turn. `nonce` grows on every ask, so the
// same turn asked twice scrolls twice. The chat reads the ask with `useTurnAsk` and forgets it with `clearTurnAsk` once it has scrolled.

export type TurnAsk = { readonly sessionId: string; readonly turnId: string; readonly nonce: number };

let ask: TurnAsk | null = null;
const listeners = new Set<() => void>();

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const emit = (): void => listeners.forEach((listener) => listener());

export const useTurnAsk = (): TurnAsk | null => useSyncExternalStore(subscribe, () => ask, () => ask);

/** Open the session's chat and ask it to show `turnId`. */
export function openSessionAtTurn(sessionId: string, turnId: string): void {
  ask = { sessionId, turnId, nonce: (ask?.nonce ?? 0) + 1 };
  emit();
  openSession(sessionId);
}

/** The ask has been served (or there is nothing to serve): forget it. */
export function clearTurnAsk(nonce: number): void {
  if (ask?.nonce === nonce) {
    ask = null;
    emit();
  }
}
