import { useSyncExternalStore } from "react";
import { assertNever } from "@agent-harness/client-sdk";

import { SendStep } from "./SendSteps";

// The first message of the new-session landing is optimistic: the chat opens at once on a session id the client made, shows the person's message,
// and the session is made and its first turn started in the background. This is the one machine of that lifecycle (one session id each):
//
//   draft --Submit--> creating(step) --Progress--> creating(step') --Started--> live
//                          |                                                      (the stored chat takes over, in the same pane)
//                          +--Failed--> failed(step) --Retry--> creating(step)
//                                          +--Discard--> draft
//   any --Deleted--> draft        an event for another session id, or one that does not fit the state, keeps the state (stale)
//
// `draft` and `live` are not kept: no entry means the chat is the stored one. A flag the view needs (busy, can retry) is derived from `kind`.

export const PendingSessionKind = { Draft: "draft", Creating: "creating", Live: "live", Failed: "failed" } as const;
export type PendingSessionKind = (typeof PendingSessionKind)[keyof typeof PendingSessionKind];

export type PendingState =
  | { readonly kind: typeof PendingSessionKind.Draft }
  | { readonly kind: typeof PendingSessionKind.Creating; readonly sessionId: string; readonly text: string; readonly fileNames: readonly string[]; readonly step: SendStep }
  | { readonly kind: typeof PendingSessionKind.Live; readonly sessionId: string }
  | { readonly kind: typeof PendingSessionKind.Failed; readonly sessionId: string; readonly text: string; readonly fileNames: readonly string[]; readonly step: SendStep; readonly error: unknown };

export const PendingEventKind = { Submit: "submit", Progress: "progress", Started: "started", Failed: "failed", Retry: "retry", Discard: "discard", Deleted: "deleted" } as const;
export type PendingEventKind = (typeof PendingEventKind)[keyof typeof PendingEventKind];

export type PendingEvent =
  | { readonly kind: typeof PendingEventKind.Submit; readonly sessionId: string; readonly text: string; readonly fileNames: readonly string[] }
  | { readonly kind: typeof PendingEventKind.Progress; readonly sessionId: string; readonly step: SendStep }
  | { readonly kind: typeof PendingEventKind.Started; readonly sessionId: string }
  | { readonly kind: typeof PendingEventKind.Failed; readonly sessionId: string; readonly error: unknown }
  | { readonly kind: typeof PendingEventKind.Retry; readonly sessionId: string }
  | { readonly kind: typeof PendingEventKind.Discard; readonly sessionId: string }
  | { readonly kind: typeof PendingEventKind.Deleted; readonly sessionId: string };

export const DRAFT: PendingState = { kind: PendingSessionKind.Draft };

export function reducePending(state: PendingState, event: PendingEvent): PendingState {
  if (event.kind === PendingEventKind.Submit) {
    return state.kind === PendingSessionKind.Draft ? { kind: PendingSessionKind.Creating, sessionId: event.sessionId, text: event.text, fileNames: event.fileNames, step: SendStep.Create } : state;
  }
  if (state.kind === PendingSessionKind.Draft || state.sessionId !== event.sessionId) return state;
  switch (event.kind) {
    case PendingEventKind.Progress:
      return state.kind === PendingSessionKind.Creating ? { ...state, step: event.step } : state;
    case PendingEventKind.Started:
      return state.kind === PendingSessionKind.Creating ? { kind: PendingSessionKind.Live, sessionId: state.sessionId } : state;
    case PendingEventKind.Failed:
      return state.kind === PendingSessionKind.Creating ? { kind: PendingSessionKind.Failed, sessionId: state.sessionId, text: state.text, fileNames: state.fileNames, step: state.step, error: event.error } : state;
    case PendingEventKind.Retry:
      return state.kind === PendingSessionKind.Failed ? { kind: PendingSessionKind.Creating, sessionId: state.sessionId, text: state.text, fileNames: state.fileNames, step: state.step } : state;
    case PendingEventKind.Discard:
      return state.kind === PendingSessionKind.Failed ? DRAFT : state;
    case PendingEventKind.Deleted:
      return DRAFT;
    default:
      return assertNever(event, "pending event");
  }
}

/** What the view draws and offers, from the state alone. */
export const isBusy = (state: PendingState): boolean => state.kind === PendingSessionKind.Creating;
export const canRetry = (state: PendingState): boolean => state.kind === PendingSessionKind.Failed;

// ── the store: one entry per session id that is creating or failed ─────────────────────────────────────────────────────────────

const entries = new Map<string, PendingState>();
const listeners = new Set<() => void>();

export function dispatchPending(event: PendingEvent): PendingState {
  const next = reducePending(entries.get(event.sessionId) ?? DRAFT, event);
  if (next.kind === PendingSessionKind.Creating || next.kind === PendingSessionKind.Failed) entries.set(event.sessionId, next);
  else entries.delete(event.sessionId);
  listeners.forEach((listener) => listener());
  return next;
}

/** The state of a session id: creating or failed while it is pending, else draft (the stored chat shows). */
export const pendingOf = (sessionId: string): PendingState => entries.get(sessionId) ?? DRAFT;
export const isPending = (sessionId: string): boolean => entries.has(sessionId);

const subscribe = (listener: () => void): (() => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export function usePendingSession(sessionId: string): PendingState {
  return useSyncExternalStore(subscribe, () => pendingOf(sessionId), () => DRAFT);
}

/** Test seam: forget every entry. */
export function resetPending(): void {
  entries.clear();
  listeners.forEach((listener) => listener());
}
