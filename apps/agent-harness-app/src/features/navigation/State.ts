import type { ParsedWorkspaceRoute } from "./Routes";

export const NavigationPhase = { Resolving: "resolving", Refreshing: "refreshing", Ready: "ready", Missing: "missing", Failed: "failed", Stopped: "stopped" } as const;
export const NavigationEventKind = { Requested: "requested", Resolved: "resolved", Missing: "missing", Failed: "failed", Stale: "stale", Stopped: "stopped" } as const;
export type NavigationState =
  | { readonly phase: "resolving"; readonly requestId: number; readonly target: string; readonly previous: ReadyNavigationState | null }
  | { readonly phase: "refreshing"; readonly requestId: number; readonly target: string; /** The view on screen: a refresh of the open address keeps it, and never makes it inert. */ readonly view: ReadyNavigationState }
  | { readonly phase: "ready"; readonly requestId: number; readonly target: string; readonly route: ParsedWorkspaceRoute; readonly rootId: string | null; /** A background refresh failed: the view is the last good one. */ readonly stale?: true }
  | { readonly phase: "missing"; readonly requestId: number; readonly target: string }
  | { readonly phase: "failed"; readonly requestId: number; readonly target: string; readonly error: unknown }
  | { readonly phase: "stopped"; readonly requestId: number; readonly target: string };
export type ReadyNavigationState = Extract<NavigationState, { phase: "ready" }>;
export const displayedNavigation = (state: NavigationState): ReadyNavigationState | null => state.phase === NavigationPhase.Ready ? state : state.phase === NavigationPhase.Resolving ? state.previous : state.phase === NavigationPhase.Refreshing ? state.view : null;
export type NavigationEvent =
  | { readonly kind: "requested"; readonly requestId: number; readonly target: string; /** A re-read of the address on screen (not a new target). */ readonly refresh?: true }
  | { readonly kind: "resolved"; readonly requestId: number; readonly target: string; readonly route: ParsedWorkspaceRoute; readonly rootId: string | null }
  | { readonly kind: "missing"; readonly requestId: number }
  | { readonly kind: "failed"; readonly requestId: number; readonly error: unknown }
  | { readonly kind: "stale"; readonly requestId: number }
  | { readonly kind: "stopped" };

/**
 * Sole lifecycle owner; request identities reject obsolete lookup and adapter results.
 * Requested(new target) -> Resolving (inert); Requested(refresh, same target as the view) -> Refreshing (never inert).
 * Resolved -> Ready; Stale or Failed in Refreshing -> Ready with stale; Failed in Resolving -> Failed; Stopped is terminal.
 */
export function navigationTransition(state: NavigationState, event: NavigationEvent): NavigationState {
  if (state.phase === NavigationPhase.Stopped) return state;
  if (event.kind === NavigationEventKind.Stopped) return { phase: NavigationPhase.Stopped, requestId: state.requestId, target: state.target };
  if (event.kind === NavigationEventKind.Requested) {
    const shown = displayedNavigation(state);
    if (event.refresh === true && shown !== null && shown.target === event.target) {
      const { stale: _stale, ...view } = shown;
      return { phase: NavigationPhase.Refreshing, requestId: event.requestId, target: event.target, view };
    }
    return { phase: NavigationPhase.Resolving, requestId: event.requestId, target: event.target, previous: shown };
  }
  if (event.requestId !== state.requestId) return state;
  switch (event.kind) {
    case NavigationEventKind.Resolved: return { phase: NavigationPhase.Ready, requestId: event.requestId, target: event.target, route: event.route, rootId: event.rootId };
    case NavigationEventKind.Missing: return { phase: NavigationPhase.Missing, requestId: state.requestId, target: state.target };
    // A failed background refresh keeps the last good view; only a lookup with nothing to show fails.
    case NavigationEventKind.Stale: return state.phase === NavigationPhase.Refreshing ? { ...state.view, stale: true } : state.phase === NavigationPhase.Resolving && state.previous !== null ? { ...state.previous, stale: true } : state;
    case NavigationEventKind.Failed:
      if (state.phase === NavigationPhase.Refreshing) return { ...state.view, stale: true };
      return { phase: NavigationPhase.Failed, requestId: state.requestId, target: state.target, error: event.error };
  }
}
