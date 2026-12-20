import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { QueryKey } from "@tanstack/react-query";
import { useMemo } from "react";

import type { ConfigDocumentKind } from "@agent-harness/client-sdk";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { documentSource } from "./History";
import type { HistoryRestore, HistorySource, VersionRef } from "./History";


export function useDocumentSource(kind: ConfigDocumentKind, key: string): HistorySource {
  const client = useClient();
  return useMemo(() => documentSource(client, kind, key), [client, kind, key]);
}

export function useVersionRows(source: HistorySource) {
  return useQuery({ queryKey: keys.versions.list(source.kind, source.key), queryFn: () => source.list(), retry: false });
}

export function useVersionDiff(source: HistorySource, from: VersionRef | null, to: VersionRef | null) {
  return useQuery({
    queryKey: [...keys.versions.list(source.kind, source.key), "diff", from, to] as const,
    queryFn: () => source.diff(from!, to!),
    enabled: from !== null && to !== null,
    retry: false,
  });
}

export function useVersionKeys(kind: ConfigDocumentKind) {
  const client = useClient();
  return useQuery({ queryKey: keys.versions.keys(kind), queryFn: async () => (await client.versions.keys({ kind, limit: 200 })).items, retry: false });
}

export type RestoreInput = { readonly version: number; readonly expectedVersion: number; readonly note?: string };

export function useRestore(source: HistorySource, invalidate: readonly QueryKey[] = [], onRestored?: (result: HistoryRestore) => void) {
  const queries = useQueryClient();
  return useMutation({
    mutationFn: ({ version, expectedVersion, note }: RestoreInput) => source.restore(version, expectedVersion, note),
    onSuccess: async (result) => {
      await Promise.all([
        queries.invalidateQueries({ queryKey: keys.versions.list(source.kind, source.key) }),
        queries.invalidateQueries({ queryKey: keys.versions.keys(source.kind) }),
        ...invalidate.map((queryKey) => queries.invalidateQueries({ queryKey })),
      ]);
      onRestored?.(result);
    },
  });
}
