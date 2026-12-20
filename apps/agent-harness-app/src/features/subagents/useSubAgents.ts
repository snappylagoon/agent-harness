import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { DelegateState } from "@agent-harness/client-sdk";
import { isFinished, partitionArchived, rollup, stateOf } from "./States";
import type { AgentView, SubAgent } from "./States";


export type SubAgentsOf = {
  readonly children: readonly SubAgent[];
  readonly counts: Readonly<Record<DelegateState, number>>;
  readonly state: AgentView | null;
  readonly loaded: boolean;
  readonly error: unknown;
};

export const ALL_STATES: readonly DelegateState[] = Object.values(DelegateState);

export function useSubAgents(sessionId: string | null): SubAgentsOf {
  const client = useClient();
  const query = useQuery({
    queryKey: keys.tree.children(sessionId ?? ""),
    queryFn: async () => (await client.sessions.children({ sessionId: sessionId ?? "" })).items,
    enabled: sessionId !== null,
  });
  const { live: children } = useMemo(() => partitionArchived(query.data ?? []), [query.data]);
  const states = children.map((child) => stateOf(child));
  const counts = Object.fromEntries(ALL_STATES.map((state) => [state, states.filter((one) => one.state === state).length])) as Record<DelegateState, number>;
  return { children, counts, state: rollup(states), loaded: query.isSuccess, error: query.error };
}
