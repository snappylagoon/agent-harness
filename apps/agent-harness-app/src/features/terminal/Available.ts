import { useQuery } from "@tanstack/react-query";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { useFlag } from "../settings/Flags";

export function useTerminalsAvailable(): boolean {
  const client = useClient();
  const dock = useFlag("dockEnabled");
  const info = useQuery({ queryKey: keys.meta.info, queryFn: () => client.meta.info(), enabled: dock, retry: false, staleTime: 60_000 });
  return dock && info.data?.features.terminals === true;
}
