import { useQuery } from "@tanstack/react-query";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { useFlag } from "../settings/Flags";

/**
 * Whether this host runs terminals (`meta.info`, `features.terminals`). Only asked when the dock is on: with the flag off nothing here runs.
 * A host that does not say (an older one, a failed call) has no terminals: the kind stays hidden everywhere.
 */
export function useTerminalsAvailable(): boolean {
  const client = useClient();
  const dock = useFlag("dockEnabled");
  const info = useQuery({ queryKey: keys.meta.info, queryFn: () => client.meta.info(), enabled: dock, retry: false, staleTime: 60_000 });
  return dock && info.data?.features.terminals === true;
}
