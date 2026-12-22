import { useSyncExternalStore } from "react";

export const InspectSection = { Overview: "overview", Trace: "trace", Prompt: "prompt", Context: "context" } as const;
export type InspectSection = (typeof InspectSection)[keyof typeof InspectSection];

export const InspectEventKind = { SelectSection: "select_section", SelectTurn: "select_turn" } as const;
export type InspectEventKind = (typeof InspectEventKind)[keyof typeof InspectEventKind];

/** `turnId` null means the newest turn. */
export type InspectState = { readonly section: InspectSection; readonly turnId: string | null };

export type InspectEvent =
  | { readonly kind: typeof InspectEventKind.SelectSection; readonly section: InspectSection }
  | { readonly kind: typeof InspectEventKind.SelectTurn; readonly turnId: string | null };

export const INSPECT_DEFAULT: InspectState = { section: InspectSection.Overview, turnId: null };

export function reduceInspect(state: InspectState, event: InspectEvent): InspectState {
  switch (event.kind) {
    case InspectEventKind.SelectSection:
      return event.section === state.section ? state : { ...state, section: event.section };
    case InspectEventKind.SelectTurn:
      return event.turnId === state.turnId ? state : { ...state, turnId: event.turnId };
  }
}

// In memory only: the choice of one session is lost on reload.
const states = new Map<string, InspectState>();
const listeners = new Set<() => void>();

export const getInspect = (sessionId: string): InspectState => states.get(sessionId) ?? INSPECT_DEFAULT;

export function dispatchInspect(sessionId: string, event: InspectEvent): void {
  const current = getInspect(sessionId);
  const next = reduceInspect(current, event);
  if (next === current) return;
  states.set(sessionId, next);
  listeners.forEach((listener) => listener());
}

export function resetInspect(): void {
  states.clear();
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useInspect = (sessionId: string): InspectState => useSyncExternalStore(subscribe, () => getInspect(sessionId), () => getInspect(sessionId));
