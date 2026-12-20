import { useQuery } from "@tanstack/react-query";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";

export function useHarnessModels(enabled: boolean) {
  const client = useClient();
  return useQuery({ queryKey: keys.harnesses.models, queryFn: () => client.harnesses.models({}), enabled, staleTime: 60_000, refetchOnWindowFocus: false, retry: false });
}
