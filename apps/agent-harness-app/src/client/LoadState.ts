import { assertNever } from "@agent-harness/client-sdk";

// What a screen draws for a query, as one value instead of two or three flags read by hand at every site. A consumer is a `switch` that ends
// in `assertNever` (the pattern at the end of this comment), so a state added here fails to compile where it is not drawn:
//
//   switch (loadState(list)) { case LoadState.Loading: ...; case LoadState.Failed: ...; case LoadState.Empty: ...;
//     case LoadState.Ready: case LoadState.Refreshing: ...; default: return assertNever(state, "load state"); }

export const LoadState = {
  /** Nothing to show yet: the first request is in flight, or a retry after a failure (there is no good data to show). */
  Loading: "loading",
  /** The last request failed and none is in flight. Stale data may still be on the query: the site decides whether to show it. */
  Failed: "failed",
  /** Loaded, and there is nothing in it (an empty list). */
  Empty: "empty",
  Ready: "ready",
  /** Loaded and showing, while a newer answer is being fetched in the background. */
  Refreshing: "refreshing",
} as const;
export type LoadState = (typeof LoadState)[keyof typeof LoadState];

/** The flags of a TanStack query this needs (any `useQuery` result has them). */
export type QueryFacts = {
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly isFetching: boolean;
  readonly data?: unknown;
};

/**
 * A query's state. After an error TanStack keeps `isError` while a retry runs when data is on the query, so an error with a fetch in flight is
 * `Loading` (the retry is visible), not `Failed`. A disabled query that never ran is `Loading` too (it is pending).
 */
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

/** The query has an answer to draw (an empty one included). */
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
