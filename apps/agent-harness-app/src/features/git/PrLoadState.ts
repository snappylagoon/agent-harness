import { assertNever } from "@agent-harness/client-sdk";

/**
 * The lifecycle of data that a view loads and keeps fresh (the PR tab, the Issues view), as ONE
 * discriminated union. Pure: no React, no I/O. The hook that uses it aborts the in-flight reads and
 * sends the unwatch call when it dispatches `Close`; the reducer only returns `Idle`.
 *
 * | State       | Event                  | Next                                                       |
 * |-------------|------------------------|------------------------------------------------------------|
 * | Idle        | Open                   | Loading                                                    |
 * | Loading     | Loaded                 | Ready                                                      |
 * | Loading     | Failed / Unavailable   | Error / Unavailable                                        |
 * | Ready       | Refresh / Invalidated  | Refreshing (keeps the value; Invalidated needs a newer revision) |
 * | Ready       | Loaded (newer)         | Ready (push update)                                        |
 * | Refreshing  | Loaded                 | Ready (clears staleSince and error)                        |
 * | Refreshing  | Failed                 | Ready with staleSince and an error line (value kept)       |
 * | Refreshing  | Unavailable            | Unavailable                                                |
 * | any         | Close                  | Idle                                                       |
 * | any         | Loaded, lower revision | ignored (same state object)                                |
 * Every other pair is ignored and returns the same state object.
 */
export const LoadPhase = {
  Idle: "idle",
  Loading: "loading",
  Ready: "ready",
  Refreshing: "refreshing",
  Error: "error",
  Unavailable: "unavailable",
} as const;
export type LoadPhase = (typeof LoadPhase)[keyof typeof LoadPhase];

export type LoadState<T> =
  | { readonly phase: typeof LoadPhase.Idle }
  | { readonly phase: typeof LoadPhase.Loading }
  | { readonly phase: typeof LoadPhase.Ready; readonly value: T; readonly revision: number; readonly staleSince?: number; readonly error?: string }
  | { readonly phase: typeof LoadPhase.Refreshing; readonly value: T; readonly revision: number; readonly staleSince?: number; readonly error?: string }
  | { readonly phase: typeof LoadPhase.Error; readonly message: string }
  | { readonly phase: typeof LoadPhase.Unavailable; readonly reason: string };

export const LoadEventKind = {
  Open: "open",
  Loaded: "loaded",
  Failed: "failed",
  Unavailable: "unavailable",
  Refresh: "refresh",
  Invalidated: "invalidated",
  Close: "close",
} as const;
export type LoadEventKind = (typeof LoadEventKind)[keyof typeof LoadEventKind];

export type LoadEvent<T> =
  | { readonly kind: typeof LoadEventKind.Open }
  | { readonly kind: typeof LoadEventKind.Loaded; readonly value: T; readonly revision: number }
  | { readonly kind: typeof LoadEventKind.Failed; readonly message: string; readonly at: number }
  | { readonly kind: typeof LoadEventKind.Unavailable; readonly reason: string }
  | { readonly kind: typeof LoadEventKind.Refresh }
  | { readonly kind: typeof LoadEventKind.Invalidated; readonly revision: number }
  | { readonly kind: typeof LoadEventKind.Close };

export const INITIAL_LOAD_STATE: LoadState<never> = { phase: LoadPhase.Idle };

export function initialLoadState<T>(): LoadState<T> {
  return INITIAL_LOAD_STATE;
}

export function reduceLoad<T>(state: LoadState<T>, event: LoadEvent<T>): LoadState<T> {
  switch (event.kind) {
    case LoadEventKind.Close:
      return state.phase === LoadPhase.Idle ? state : { phase: LoadPhase.Idle };
    case LoadEventKind.Open:
      return state.phase === LoadPhase.Idle ? { phase: LoadPhase.Loading } : state;
    case LoadEventKind.Loaded:
      switch (state.phase) {
        case LoadPhase.Loading:
          return { phase: LoadPhase.Ready, value: event.value, revision: event.revision };
        case LoadPhase.Refreshing:
          // The refresh answer ends the loop, even at the same revision. A lower one is stale.
          return event.revision < state.revision ? state : { phase: LoadPhase.Ready, value: event.value, revision: event.revision };
        case LoadPhase.Ready:
          // A push of a newer value. The same or a lower revision is a duplicate or a stale event.
          return event.revision <= state.revision ? state : { phase: LoadPhase.Ready, value: event.value, revision: event.revision };
        default:
          return state;
      }
    case LoadEventKind.Failed:
      switch (state.phase) {
        case LoadPhase.Loading:
          return { phase: LoadPhase.Error, message: event.message };
        case LoadPhase.Refreshing:
          // Keep the value. Keep the time of the first failure.
          return { phase: LoadPhase.Ready, value: state.value, revision: state.revision, staleSince: state.staleSince ?? event.at, error: event.message };
        default:
          return state;
      }
    case LoadEventKind.Unavailable:
      return state.phase === LoadPhase.Loading || state.phase === LoadPhase.Refreshing ? { phase: LoadPhase.Unavailable, reason: event.reason } : state;
    case LoadEventKind.Refresh:
      return state.phase === LoadPhase.Ready ? refreshing(state) : state;
    case LoadEventKind.Invalidated:
      // Only a newer revision starts a refresh. A duplicate or a stale event is a no-op, also while refreshing.
      return state.phase === LoadPhase.Ready && event.revision > state.revision ? refreshing(state) : state;
    default:
      return assertNever(event, "load event");
  }
}

function refreshing<T>(state: Extract<LoadState<T>, { phase: typeof LoadPhase.Ready }>): LoadState<T> {
  return { phase: LoadPhase.Refreshing, value: state.value, revision: state.revision, staleSince: state.staleSince, error: state.error };
}

/** True while a read is in flight (the UI shows a spinner, never a boolean flag). */
export function isBusy(state: LoadState<unknown>): boolean {
  return state.phase === LoadPhase.Loading || state.phase === LoadPhase.Refreshing;
}

/** The held value, also while refreshing or after a failed refresh. */
export function valueOf<T>(state: LoadState<T>): T | undefined {
  return state.phase === LoadPhase.Ready || state.phase === LoadPhase.Refreshing ? state.value : undefined;
}

/** The "data may be old" line, or null when the data is fresh. */
export function staleLine<T>(state: LoadState<T>): string | null {
  if ((state.phase !== LoadPhase.Ready && state.phase !== LoadPhase.Refreshing) || state.staleSince === undefined) return null;
  return state.error ? `Showing older data since ${new Date(state.staleSince).toISOString()}: ${state.error}` : `Showing older data since ${new Date(state.staleSince).toISOString()}`;
}
