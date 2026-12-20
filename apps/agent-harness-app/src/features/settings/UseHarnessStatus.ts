import { useQuery } from "@tanstack/react-query";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";

export function useHarnessStatus() {
  const client = useClient();
  return useQuery({ queryKey: keys.harnesses.status, queryFn: () => client.harnesses.status({}), staleTime: 60_000, refetchOnWindowFocus: false, retry: false });
}
