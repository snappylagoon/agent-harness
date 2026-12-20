import { useQuery } from "@tanstack/react-query";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";

export function useWhoami(): string | null {
  const client = useClient();
  const who = useQuery({ queryKey: keys.meta.whoami, queryFn: () => client.meta.whoami(), retry: false, staleTime: 60_000 });
  return who.data?.caller.id ?? null;
}
