import { useQuery } from "@tanstack/react-query";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import type { AttentionItem } from "./Grouping";


export function useAttentionTiers(projectId: string | null, enabled = true) {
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
