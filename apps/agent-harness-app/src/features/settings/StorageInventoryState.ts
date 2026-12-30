import type { StorageInventorySummary } from "@agent-harness/client-sdk";

export const InventoryPhase = {
  Idle: "idle",
  Loading: "loading",
  Failed: "failed",
  Ready: "ready",
  Refreshing: "refreshing",
  Stale: "stale",
} as const;

export type InventoryState =
  | { readonly phase: "idle" }
  | { readonly phase: "loading" }
  | { readonly phase: "failed" }
  | { readonly phase: "ready"; readonly snapshot: StorageInventorySummary }
  | { readonly phase: "refreshing"; readonly snapshot: StorageInventorySummary }
  | { readonly phase: "stale"; readonly snapshot: StorageInventorySummary };

/** Query owns requests, cancellation and ordering; this is only its presentation. */
export function inventoryState(query: {
  readonly data?: StorageInventorySummary;
  readonly isFetching: boolean;
  readonly isError: boolean;
}): InventoryState {
  if (query.data !== undefined) {
    return {
      phase: query.isFetching ? InventoryPhase.Refreshing : query.isError ? InventoryPhase.Stale : InventoryPhase.Ready,
      snapshot: query.data,
    };
  }
  return { phase: query.isFetching ? InventoryPhase.Loading : query.isError ? InventoryPhase.Failed : InventoryPhase.Idle };
}
