import { useQuery } from "@tanstack/react-query";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";

/** The `harnesses.status` answer, one query for Settings > Harnesses and the session settings' harness field (the same key, so a Refresh updates both). */
export function useHarnessStatus() {
  const client = useClient();
  return useQuery({ queryKey: keys.harnesses.status, queryFn: () => client.harnesses.status({}), staleTime: 60_000, refetchOnWindowFocus: false, retry: false });
}
