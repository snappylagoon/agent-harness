import { useQuery, useQueryClient } from "@tanstack/react-query";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { newestHarnessResponse } from "../models/HarnessResponses";

/** The `harnesses.status` answer, one query for Settings > Harnesses and the session settings' harness field (the same key, so a Refresh updates both). */
export function useHarnessStatus(enabled = true) {
  const client = useClient();
  const queries = useQueryClient();
  return useQuery({ queryKey: keys.harnesses.status, queryFn: async () => {
    const answer = await client.harnesses.status({});
    return newestHarnessResponse(queries.getQueryData<typeof answer>(keys.harnesses.status), answer);
  }, enabled, staleTime: 60_000, refetchOnWindowFocus: false, retry: false });
}
