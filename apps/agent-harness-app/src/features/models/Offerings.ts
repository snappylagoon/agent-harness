import { useQuery } from "@tanstack/react-query";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import type { ModelChoice } from "../chat/Settings";

export type Offerings = ReturnType<typeof useOfferings>;

/** The enabled model offerings; the new-session dialog reads the same cache entry. */
export function useOfferings() {
  const client = useClient();
  return useQuery({ queryKey: keys.models, queryFn: async () => (await client.models.list({})).items.filter((offering) => offering.enabled) });
}

/** The choice for a session that does not exist yet (the new-session landing): held by the caller, used when the session is created. */
export type DraftModel = { readonly value: ModelChoice; readonly onChange: (choice: ModelChoice) => void };
