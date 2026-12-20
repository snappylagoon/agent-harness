import { assertNever } from "@agent-harness/client-sdk";


export const LoadState = {
  Loading: "loading",
  Failed: "failed",
  Empty: "empty",
  Ready: "ready",
  Refreshing: "refreshing",
} as const;
export type LoadState = (typeof LoadState)[keyof typeof LoadState];

export type QueryFacts = {
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly isFetching: boolean;
  readonly data?: unknown;
};

export function loadState(query: QueryFacts): LoadState {
  if (query.isPending) {
    return LoadState.Loading;
  }
  if (query.isError) {
    return query.isFetching ? LoadState.Loading : LoadState.Failed;
  }
  if (Array.isArray(query.data) && query.data.length === 0) {
    return LoadState.Empty;
  }
  return query.isFetching ? LoadState.Refreshing : LoadState.Ready;
}

export function isLoaded(state: LoadState): boolean {
  switch (state) {
    case LoadState.Empty:
    case LoadState.Ready:
    case LoadState.Refreshing:
      return true;
    case LoadState.Loading:
    case LoadState.Failed:
      return false;
    default:
      return assertNever(state, "load state");
  }
}
