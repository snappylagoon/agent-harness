import { useQueries } from "@tanstack/react-query";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";

/** `computer.status` of each session, read again when a computer event arrives (the bus rows in events/invalidation/computer.ts). */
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
