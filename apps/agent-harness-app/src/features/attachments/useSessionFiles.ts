import { useQuery } from "@tanstack/react-query";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { ingestOf } from "../files/Ingest";
import { usePollWhile } from "../files/Uploads";

/** The files of a session, looked at again while one is still being read. The panel and the chat header's count share its query key. */
export function useSessionFiles(sessionId: string | null) {
  const client = useClient();
  const list = useQuery({
    queryKey: keys.files.list(sessionId ?? ""),
    queryFn: async () => (await client.files.list({ sessionId: sessionId! })).items,
    enabled: sessionId !== null,
  });
  const files = list.data ?? [];
  usePollWhile(files.some((file) => !ingestOf(file.ingestState).settled), () => void list.refetch());
  return { list, files };
}
