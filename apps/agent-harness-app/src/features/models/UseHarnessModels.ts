import { useQuery, useQueryClient } from "@tanstack/react-query";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { newestHarnessResponse, harnessModelsAtStatus } from "./HarnessResponses";
import { useHarnessStatus } from "../settings/UseHarnessStatus";

export function useHarnessModels(enabled: boolean) {
  const client = useClient();
  const queries = useQueryClient();
  const status = useHarnessStatus(enabled);
  return useQuery({ queryKey: keys.harnesses.models, queryFn: async () => {
    const answer = await client.harnesses.models({});
    return newestHarnessResponse(queries.getQueryData<typeof answer>(keys.harnesses.models), answer);
  }, select: answer => harnessModelsAtStatus(answer, status.data), enabled, staleTime: 60_000, refetchOnWindowFocus: false, retry: false });
}
