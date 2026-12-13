import type { ReactNode } from "react";

import { assertNever } from "@agent-harness/client-sdk";

import { LoadState } from "../client/LoadState";
import { messageOf } from "../lib/Errors";
import { ProblemAlert } from "./ProblemAlert";

/**
 * What a list or a panel says besides its rows, for one query state: `loading` while it loads, the failure in place, `empty` when it loaded and has
 * no rows to draw (`emptyNow`: the query's data, or what a filter leaves of it, is empty). A switch over the whole enum: a new state fails to compile here.
 */
export function LoadNotice({ state, error, loading = null, empty = null, emptyNow }: { state: LoadState; error: unknown; loading?: ReactNode; empty?: ReactNode; emptyNow: boolean }) {
  switch (state) {
    case LoadState.Loading:
      return <>{loading}</>;
    case LoadState.Failed:
      return <ProblemAlert message={messageOf(error)} />;
    case LoadState.Empty:
    case LoadState.Ready:
    case LoadState.Refreshing:
      return <>{emptyNow ? empty : null}</>;
    default:
      return assertNever(state, "load state");
  }
}
