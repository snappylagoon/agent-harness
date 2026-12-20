import { useSyncExternalStore } from "react";

import { openSession } from "../sessions/BackButton";


export type TurnAsk = { readonly sessionId: string; readonly turnId: string; readonly nonce: number };

let ask: TurnAsk | null = null;
const listeners = new Set<() => void>();

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const emit = (): void => listeners.forEach((listener) => listener());

export const useTurnAsk = (): TurnAsk | null => useSyncExternalStore(subscribe, () => ask, () => ask);

export function openSessionAtTurn(sessionId: string, turnId: string): void {
  ask = { sessionId, turnId, nonce: (ask?.nonce ?? 0) + 1 };
  emit();
  openSession(sessionId);
}

export function clearTurnAsk(nonce: number): void {
  if (ask?.nonce === nonce) {
    ask = null;
    emit();
  }
}
