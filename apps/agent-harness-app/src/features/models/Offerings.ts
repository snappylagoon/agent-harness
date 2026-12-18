import { useQuery } from "@tanstack/react-query";

import { useClient } from "../../client/ClientProvider";
import { STALE_MS, keys } from "../../client/Query";
import type { ModelChoice } from "../chat/Settings";

export type Offerings = ReturnType<typeof useOfferings>;

/** Every model offering as the host lists it: the one shape `keys.models` holds (the Models screen reads it whole). */
export function useAllOfferings() {
  const client = useClient();
  return useQuery({ queryKey: keys.models, queryFn: async () => (await client.models.list({})).items, staleTime: STALE_MS.models });
}

/** The enabled model offerings, taken from the same cache entry with `select`; the new-session dialog reads them too. */
export function useOfferings() {
  const client = useClient();
  return useQuery({ queryKey: keys.models, queryFn: async () => (await client.models.list({})).items, select: (items) => items.filter((offering) => offering.enabled), staleTime: STALE_MS.models });
}

/** The choice for a session that does not exist yet (the new-session landing): held by the caller, used when the session is created. */
export type DraftModel = { readonly value: ModelChoice; readonly onChange: (choice: ModelChoice) => void };

/** The harness for a session that does not exist yet ("" is the default loop): held by the caller, written into the session layer when the session is created. */
export type DraftHarness = { readonly value: string; readonly onChange: (harness: string) => void };
