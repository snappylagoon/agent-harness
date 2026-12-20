import { useQueries, useQuery } from "@tanstack/react-query";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";

export function useHostComputerStatus(enabled: boolean) {
  const client = useClient();
  return useQuery({ queryKey: keys.computer.host, queryFn: () => client.computer.status({}), staleTime: 30_000, enabled });
}

export function useComputerStatuses(sessionIds: readonly string[]) {
  const client = useClient();
  return useQueries({
    queries: sessionIds.map((sessionId) => ({
      queryKey: keys.computer.status(sessionId),
      queryFn: () => client.computer.status({ sessionId }),
      staleTime: 30_000,
    })),
  });
}
