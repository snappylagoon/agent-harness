import { useQuery } from "@tanstack/react-query";

import { useClient } from "../../client/ClientProvider";
import { STALE_MS, keys } from "../../client/Query";
import type { ModelChoice } from "../chat/Settings";

export type Offerings = ReturnType<typeof useOfferings>;

export function useAllOfferings() {
  const client = useClient();
  return useQuery({ queryKey: keys.models, queryFn: async () => (await client.models.list({})).items, staleTime: STALE_MS.models });
}

export function useOfferings() {
  const client = useClient();
  return useQuery({ queryKey: keys.models, queryFn: async () => (await client.models.list({})).items, select: (items) => items.filter((offering) => offering.enabled), staleTime: STALE_MS.models });
}

export type DraftModel = { readonly value: ModelChoice; readonly onChange: (choice: ModelChoice) => void };

export type DraftHarness = { readonly value: string; readonly onChange: (harness: string) => void };
