import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { DelegateState } from "@agent-harness/client-sdk";
import { isFinished, partitionArchived, rollup, stateOf } from "./States";
import type { AgentView, SubAgent } from "./States";

// The sub-agents of one session as the composer and the tree see them: `sessions.children` (each child with its latest turn's state, its
// turns and cost). Not polled: the bus events of a turn, a job and a delegate invalidate `keys.tree` (`useBusInvalidation`).

export type SubAgentsOf = {
  /** The live ones (not archived), oldest first. */
  readonly children: readonly SubAgent[];
  /** The ones the host archived under this session after their lifetime (or a person archived), newest first: shown in a collapsed group, readable and restorable. */
  readonly archived: readonly SubAgent[];
  /** How many of them are in each state. */
  readonly counts: Readonly<Record<DelegateState, number>>;
  /** What the group shows as one: null when there are none. */
  readonly state: AgentView | null;
  readonly loaded: boolean;
  readonly error: unknown;
};

export const ALL_STATES: readonly DelegateState[] = Object.values(DelegateState);

/** The children of `sessionId`; null reads nothing. */
export function useSubAgents(sessionId: string | null): SubAgentsOf {
  const client = useClient();
  const query = useQuery({
    queryKey: keys.tree.children(sessionId ?? ""),
    queryFn: async () => (await client.sessions.children({ sessionId: sessionId ?? "" })).items,
    enabled: sessionId !== null,
  });
  const { live: children, archived } = useMemo(() => partitionArchived(query.data ?? []), [query.data]);
  const states = children.map((child) => stateOf(child));
  const counts = Object.fromEntries(ALL_STATES.map((state) => [state, states.filter((one) => one.state === state).length])) as Record<DelegateState, number>;
  return { children, archived, counts, state: rollup(states), loaded: query.isSuccess, error: query.error };
}
