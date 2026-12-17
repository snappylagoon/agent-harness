import { useQuery } from "@tanstack/react-query";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";

/**
 * The models each harness offers (`harnesses.models`): the model picker lists them under the harness when a session runs on one. Same staleTime as `useHarnessStatus`;
 * the host caches the list per probe, so a later probe gives a new list. Only enabled when a harness is in use (`enabled`), so the default loop never asks.
 */
export function useHarnessModels(enabled: boolean) {
  const client = useClient();
  return useQuery({ queryKey: keys.harnesses.models, queryFn: () => client.harnesses.models({}), enabled, staleTime: 60_000, refetchOnWindowFocus: false, retry: false });
}
