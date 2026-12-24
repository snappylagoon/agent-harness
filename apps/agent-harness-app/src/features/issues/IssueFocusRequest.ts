import { useSyncExternalStore } from "react";

import { ProviderId } from "@agent-harness/core/Projects";

import type { GitIssueRef } from "../../client/Issues";

/**
 * A request to show one issue in the Issues view (for example from the issue chip of a pull request).
 * One owner holds it: the view takes it once; a request for another project waits, and a new one replaces an older one.
 *
 * | state   | requested        | taken (same project) | taken (other project) | dismissed |
 * |---------|------------------|----------------------|-----------------------|-----------|
 * | idle    | pending          | idle                 | idle                  | idle      |
 * | pending | pending (new)    | idle                 | pending               | idle      |
 */
export const IssueFocusPhase = { Idle: "idle", Pending: "pending" } as const;
export type IssueFocusPhase = (typeof IssueFocusPhase)[keyof typeof IssueFocusPhase];

export type IssueFocusState =
  | { readonly phase: typeof IssueFocusPhase.Idle }
  | { readonly phase: typeof IssueFocusPhase.Pending; readonly projectId: string; readonly ref: GitIssueRef };

export const IssueFocusEventKind = { Requested: "requested", Taken: "taken", Dismissed: "dismissed" } as const;
export type IssueFocusEvent =
  | { readonly kind: typeof IssueFocusEventKind.Requested; readonly projectId: string; readonly ref: GitIssueRef }
  | { readonly kind: typeof IssueFocusEventKind.Taken; readonly projectId: string }
  | { readonly kind: typeof IssueFocusEventKind.Dismissed };

export const IDLE_ISSUE_FOCUS: IssueFocusState = { phase: IssueFocusPhase.Idle };

export function reduceIssueFocus(state: IssueFocusState, event: IssueFocusEvent): IssueFocusState {
  switch (event.kind) {
    case IssueFocusEventKind.Requested:
      return { phase: IssueFocusPhase.Pending, projectId: event.projectId, ref: event.ref };
    case IssueFocusEventKind.Taken:
      return state.phase === IssueFocusPhase.Pending && state.projectId === event.projectId ? IDLE_ISSUE_FOCUS : state;
    case IssueFocusEventKind.Dismissed:
      return IDLE_ISSUE_FOCUS;
  }
}

/** The reference of an issue known only by its number (a linked issue of a pull request). It matches what the GitHub tracker forms: the key is `#<number>`. */
export const linkedIssueRef = (number: number): GitIssueRef => ({ provider: ProviderId.Github, id: String(number), key: `#${number}` });

let held: IssueFocusState = IDLE_ISSUE_FOCUS;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void): (() => void) => { listeners.add(listener); return () => listeners.delete(listener); };

export function dispatchIssueFocus(event: IssueFocusEvent): void {
  const next = reduceIssueFocus(held, event);
  if (next === held) return;
  held = next;
  listeners.forEach((listener) => listener());
}

export const requestIssueFocus = (projectId: string, ref: GitIssueRef): void => dispatchIssueFocus({ kind: IssueFocusEventKind.Requested, projectId, ref });
export const useIssueFocus = (): IssueFocusState => useSyncExternalStore(subscribe, () => held, () => held);
