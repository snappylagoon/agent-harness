import { useQuery } from "@tanstack/react-query";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { ingestOf } from "../files/Ingest";
import { usePollWhile } from "../files/Uploads";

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
