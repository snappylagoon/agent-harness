import { useQuery } from "@tanstack/react-query";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { hostPublishes } from "./invalidation";

export function useHostPublishes(domain: string): boolean {
  const client = useClient();
  const info = useQuery({ queryKey: keys.meta.info, queryFn: () => client.meta.info(), retry: false, staleTime: 60_000 });
  return hostPublishes(info.data?.features.eventTypes, domain);
}
