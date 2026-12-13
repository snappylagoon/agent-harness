import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { MethodParams, MethodResult } from "@agent-harness/client-sdk";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import type { OperationCatalogue } from "./Catalogue";

// The operations' data: the catalogue (the table, from the host), a session's runs (filtered, paged) and the action that runs one now.

export type OperationRunsFilter = Pick<MethodParams<"sessions.operations.list">, "aspect" | "operation" | "status" | "turnId">;
export type OperationRunPage = MethodResult<"sessions.operations.list">;
export type OperationRunItem = OperationRunPage["items"][number];
export type RunOperationInput = Omit<MethodParams<"sessions.operations.run">, "sessionId">;

/** The table of the operations; it changes with the host's version only, so it is read once and kept. */
export function useOperationsCatalogue() {
  const client = useClient();
  return useQuery<OperationCatalogue>({ queryKey: keys.operations.catalogue, queryFn: () => client.operations.catalogue({}), staleTime: Infinity });
}

/** The runs of a session's operations, newest first, a page at a time (`fetchNextPage` while `hasNextPage`). */
export function useSessionOperationRuns(sessionId: string | null, filter: OperationRunsFilter = {}, limit = 50) {
  const client = useClient();
  return useInfiniteQuery({
    queryKey: keys.operations.runs(sessionId ?? "", filter),
    enabled: sessionId !== null,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => client.sessions.operations.list({ sessionId: sessionId!, ...filter, limit, ...(pageParam === null ? {} : { cursor: pageParam }) }),
    getNextPageParam: (last: OperationRunPage) => last.nextCursor ?? undefined,
  });
}

/** Runs an operation now (`/rename`, `/compact`, a summary); the session, its runs and its usage are read again after it. */
export function useRunOperation(sessionId: string) {
  const client = useClient();
  const queries = useQueryClient();
  return useMutation({
    mutationFn: (input: RunOperationInput) => client.sessions.operations.run({ sessionId, ...input }),
    onSuccess: async () => {
      await Promise.all([queries.invalidateQueries({ queryKey: keys.sessions.all }), queries.invalidateQueries({ queryKey: keys.operations.all }), queries.invalidateQueries({ queryKey: keys.usage.all })]);
    },
  });
}
