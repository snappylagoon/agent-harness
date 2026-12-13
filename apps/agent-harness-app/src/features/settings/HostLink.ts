import { assertNever } from "@agent-harness/client-sdk";

import { LoadState, loadState } from "../../client/LoadState";
import type { QueryFacts } from "../../client/LoadState";

// The Connection badge of the settings screen: is the engine answering. Derived from the host query's load state, so a retry after a
// failure reads "checking" (the query keeps its error while it refetches) and a background refresh of a healthy host stays "reachable".

export const HostLink = { Checking: "checking", Failed: "failed", Reachable: "reachable" } as const;
export type HostLink = (typeof HostLink)[keyof typeof HostLink];

export function hostLinkOf(host: QueryFacts): HostLink {
  const state = loadState(host);
  switch (state) {
    case LoadState.Loading:
      return HostLink.Checking;
    case LoadState.Failed:
      return HostLink.Failed;
    case LoadState.Empty:
    case LoadState.Ready:
    case LoadState.Refreshing:
      return HostLink.Reachable;
    default:
      return assertNever(state, "load state");
  }
}
