import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { native } from "../../native/Native";
import { IDLE, isActive, parseStatus, viewOf } from "./State";
import type { RebuildStatus } from "./State";
import type { RebuildInfo } from "./Contract";

const POLL_MS = 2_000;
const INFO_KEY = ["rebuild", "info"] as const;
const STATUS_KEY = ["rebuild", "status"] as const;
const NO_INFO: RebuildInfo = { available: false, root: null, profiles: [], lastProfile: null };

/** The rebuild as the dialog shows it. Polls the status file while the dialog is open or a rebuild is active; otherwise it asks once. */
export function useRebuild(open: boolean) {
  const rebuild = native.rebuild();
  const client = useQueryClient();
  const info = useQuery({ queryKey: INFO_KEY, queryFn: () => (rebuild === undefined ? NO_INFO : rebuild.info()), staleTime: Infinity });
  const available = info.data?.available === true;
  const reply = useQuery({
    queryKey: STATUS_KEY,
    enabled: available,
    queryFn: async () => {
      const read = await rebuild!.status();
      return { status: parseStatus(read.status), log: read.log };
    },
    refetchInterval: (query) => (open || (query.state.data !== undefined && isActive(query.state.data.status)) ? POLL_MS : false),
  });
  const refresh = () => client.invalidateQueries({ queryKey: STATUS_KEY });
  const command = (run: () => Promise<void>) => ({ mutationFn: run, onSettled: refresh });
  const start = useMutation({ mutationFn: (profile: string) => rebuild!.start(profile), onSettled: refresh });
  const swap = useMutation<void, Error, boolean | undefined>({ mutationFn: (force) => rebuild!.swap(force), onSettled: refresh });
  const cancel = useMutation(command(() => rebuild!.cancel()));
  const ack = useMutation(command(() => rebuild!.ack()));
  const status: RebuildStatus = reply.data === undefined ? IDLE : viewOf(reply.data.status, Date.now());
  return { info: info.data ?? NO_INFO, status, log: reply.data?.log ?? "", start, swap, cancel, ack };
}
