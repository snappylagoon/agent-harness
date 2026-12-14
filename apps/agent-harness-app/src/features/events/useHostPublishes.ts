import { useQuery } from "@tanstack/react-query";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { hostPublishes } from "./invalidation";

/**
 * Whether this host publishes the event types of `domain` (`meta.info`, `features.event_types`). True only when the host lists a type of the
 * domain; an older host (no list) and a failed call are unknown, so false: a screen that would otherwise poll keeps its slow poll.
 */
export function useHostPublishes(domain: string): boolean {
  const client = useClient();
  const info = useQuery({ queryKey: keys.meta.info, queryFn: () => client.meta.info(), retry: false, staleTime: 60_000 });
  return hostPublishes(info.data?.features.eventTypes, domain);
}
