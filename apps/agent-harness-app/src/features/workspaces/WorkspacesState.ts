/**
 * The load state of the Workspaces tab (right sidebar). One reducer owns it; the view derives everything from the state.
 *
 * | State    | Event                  | Next                                      |
 * |----------|------------------------|-------------------------------------------|
 * | any      | Load                   | Loading (new request id)                  |
 * | Ready    | Refresh                | Refreshing: Ready with the same items     |
 * | other    | Refresh                | Loading (new request id)                  |
 * | Error    | Retry                  | Loading (new request id)                  |
 * | in flight| Loaded(current id)     | Ready(items)                              |
 * | in flight| Failed(current id)     | Error(error)                              |
 * | any      | Loaded/Failed, old id  | unchanged (stale answer)                  |
 */
export const WorkspacesStatus = {
  Loading: "loading",
  Ready: "ready",
  Error: "error",
} as const;
export type WorkspacesStatus = (typeof WorkspacesStatus)[keyof typeof WorkspacesStatus];

export const WorkspacesEventKind = {
  Load: "load",
  Loaded: "loaded",
  Failed: "failed",
  Refresh: "refresh",
  Retry: "retry",
} as const;
export type WorkspacesEventKind = (typeof WorkspacesEventKind)[keyof typeof WorkspacesEventKind];

export interface WorkspacesError {
  readonly code: string;
  readonly message: string;
}

/** `requestId` is the id of the request the state waits for. `refreshing` items are the last good items shown while a refresh runs. */
export type WorkspacesState<T> =
  | { readonly status: typeof WorkspacesStatus.Loading; readonly requestId: number }
  | { readonly status: typeof WorkspacesStatus.Ready; readonly requestId: number; readonly items: readonly T[]; readonly pending: boolean }
  | { readonly status: typeof WorkspacesStatus.Error; readonly requestId: number; readonly error: WorkspacesError };

export type WorkspacesEvent<T> =
  | { readonly kind: typeof WorkspacesEventKind.Load }
  | { readonly kind: typeof WorkspacesEventKind.Loaded; readonly requestId: number; readonly items: readonly T[] }
  | { readonly kind: typeof WorkspacesEventKind.Failed; readonly requestId: number; readonly error: WorkspacesError }
  | { readonly kind: typeof WorkspacesEventKind.Refresh }
  | { readonly kind: typeof WorkspacesEventKind.Retry };

export function initialWorkspaces<T = never>(): WorkspacesState<T> {
  return { status: WorkspacesStatus.Loading, requestId: 0 };
}

/** The items to show: the last good ones while a refresh runs, none otherwise. */
export function workspacesItems<T>(state: WorkspacesState<T>): readonly T[] {
  return state.status === WorkspacesStatus.Ready ? state.items : [];
}

export function reduceWorkspaces<T>(state: WorkspacesState<T>, event: WorkspacesEvent<T>): WorkspacesState<T> {
  const next = state.requestId + 1;
  switch (event.kind) {
    case WorkspacesEventKind.Load:
      return { status: WorkspacesStatus.Loading, requestId: next };
    case WorkspacesEventKind.Retry:
      return state.status === WorkspacesStatus.Error ? { status: WorkspacesStatus.Loading, requestId: next } : state;
    case WorkspacesEventKind.Refresh:
      return state.status === WorkspacesStatus.Ready
        ? { ...state, requestId: next, pending: true }
        : { status: WorkspacesStatus.Loading, requestId: next };
    case WorkspacesEventKind.Loaded:
      if (event.requestId !== state.requestId || !inFlight(state)) return state;
      return { status: WorkspacesStatus.Ready, requestId: state.requestId, items: event.items, pending: false };
    case WorkspacesEventKind.Failed:
      if (event.requestId !== state.requestId || !inFlight(state)) return state;
      return { status: WorkspacesStatus.Error, requestId: state.requestId, error: event.error };
  }
}

/** A request is in flight in Loading and in a Ready that is refreshing. */
function inFlight<T>(state: WorkspacesState<T>): boolean {
  return state.status === WorkspacesStatus.Loading || (state.status === WorkspacesStatus.Ready && state.pending);
}
