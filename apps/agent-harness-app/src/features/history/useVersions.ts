import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { QueryKey } from "@tanstack/react-query";
import { useMemo } from "react";

import type { ConfigDocumentKind } from "@agent-harness/client-sdk";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { documentSource } from "./History";
import type { HistoryRestore, HistorySource, VersionRef } from "./History";

// The queries and the restore of the history UI. Every key is under `keys.versions.list(kind, key)` (a diff too), so one invalidation refreshes the list and
// the compare of a document.

/** The source of a file-backed document on the app's client. */
export function useDocumentSource(kind: ConfigDocumentKind, key: string): HistorySource {
  const client = useClient();
  return useMemo(() => documentSource(client, kind, key), [client, kind, key]);
}

/** The versions of the source, newest first. A caller without the ConfigAdmin scope gets a refusal, not a retry. */
export function useVersionRows(source: HistorySource) {
  return useQuery({ queryKey: keys.versions.list(source.kind, source.key), queryFn: () => source.list(), retry: false });
}

/** What the server says changed from one version to another. */
export function useVersionDiff(source: HistorySource, from: VersionRef | null, to: VersionRef | null) {
  return useQuery({
    queryKey: [...keys.versions.list(source.kind, source.key), "diff", from, to] as const,
    queryFn: () => source.diff(from!, to!),
    enabled: from !== null && to !== null,
    retry: false,
  });
}

/** The documents of a file-backed kind that have a history (`versions.keys`), deleted ones included. */
export function useVersionKeys(kind: ConfigDocumentKind) {
  const client = useClient();
  return useQuery({ queryKey: keys.versions.keys(kind), queryFn: async () => (await client.versions.keys({ kind, limit: 200 })).items, retry: false });
}

export type RestoreInput = { readonly version: number; readonly expectedVersion: number; readonly note?: string };

/** Restores a version. On success the history of the document, the keys of its kind and every key of `invalidate` (the owning entity's) are read again. */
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
