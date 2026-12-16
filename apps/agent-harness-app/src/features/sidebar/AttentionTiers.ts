import { useQuery } from "@tanstack/react-query";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import type { AttentionItem } from "./Grouping";

// The attention tier of each session in the sidebar's scope (`sessions.attention`). It sits under the `sessions` query root, so the bus invalidation (turn, approval and session events) refreshes it: no polling and no subscription of its own.

/** The tiers of a project's chats (null: the chats with no project), by session id. Read only when `enabled` (Smart sort is on). */
export function useAttentionTiers(projectId: string | null, enabled: boolean) {
  const client = useClient();
  return useQuery({
    queryKey: keys.sessions.attention(projectId ?? ""),
    enabled,
    queryFn: async (): Promise<ReadonlyMap<string, AttentionItem>> => {
      const result = await client.sessions.attention(projectId === null ? { noProject: true, topLevel: true } : { projectId, topLevel: true });
      return new Map(result.items.map((item) => [item.sessionId, item]));
    },
  });
}
