import { useQueries, useQuery } from "@tanstack/react-query";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";

/** The host-wide `computer.status` (no session): what Settings > Computer reads when no chat is on screen. */
export function useHostComputerStatus(enabled: boolean) {
  const client = useClient();
  return useQuery({ queryKey: keys.computer.host, queryFn: () => client.computer.status({}), staleTime: 30_000, enabled });
}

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
