import type { ReactNode } from "react";

import { assertNever } from "@agent-harness/client-sdk";

import { LoadState } from "../client/LoadState";
import { messageOf } from "../lib/Errors";
import { ProblemAlert } from "./ProblemAlert";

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
