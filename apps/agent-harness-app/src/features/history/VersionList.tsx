import type { ConfigDocumentKind } from "@agent-harness/client-sdk";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useState } from "react";

import { formatTime } from "../../lib/Format";
import { latestOf } from "./History";
import type { HistoryRow } from "./History";
import { useVersionKeys } from "./useVersions";

// The versions of one document, newest first. Picking one version means "against the current one", picking two compares them (the host keeps at most two:
// `toggleSelection`). The row's Restore button belongs to the host of the list (`onRestore`), which opens the restore dialog.

export type VersionListProps = {
  readonly rows: readonly HistoryRow[];
  readonly selected: readonly number[];
  readonly onToggle: (version: number) => void;
  /** Present: each row gets a Restore button that calls it. */
  readonly onRestore?: (row: HistoryRow) => void;
};

export function VersionList({ rows, selected, onToggle, onRestore }: VersionListProps) {
  const latest = latestOf(rows);
  if (rows.length === 0) {
    return <p className="text-sm text-muted-foreground">No versions yet.</p>;
  }
  return (
    <ul aria-label="Versions" className="flex flex-col divide-y rounded-lg border">
      {rows.map((row) => (
        <li key={row.version} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
          <input
            type="checkbox"
            className="size-4 accent-primary"
            aria-label={`Select version ${row.version}`}
            checked={selected.includes(row.version)}
            onChange={() => onToggle(row.version)}
          />
          <span className="font-medium tabular-nums">v{row.version}</span>
          {row.version === latest ? <Badge variant="outline">current</Badge> : null}
          {row.source === null ? null : <Badge variant="secondary">{row.source}</Badge>}
          {row.restoredFrom === null ? null : <Badge variant="outline">restored from v{row.restoredFrom}</Badge>}
          {row.redacted ? <Badge variant="destructive">redacted</Badge> : null}
          {row.purged ? <Badge variant="destructive">purged</Badge> : null}
          <span className="text-xs text-muted-foreground">
            {row.author ?? "file edit"} · {formatTime(row.createdAt)}
          </span>
          {row.note === null ? null : <span className="min-w-0 truncate text-xs">{row.note}</span>}
          {onRestore === undefined ? null : (
            <Button type="button" size="xs" variant="outline" className="ml-auto" aria-label={`Restore version ${row.version}`} onClick={() => onRestore(row)}>
              Restore
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}

export type VersionKeyListProps = {
  readonly kind: ConfigDocumentKind;
  /** The key a person picks to see its history (a deleted one can be restored from there). */
  readonly onPick: (key: string) => void;
  /** Start with only the deleted documents shown. */
  readonly deletedOnly?: boolean;
};

/** The documents of a kind that have a history, with a "Deleted" filter: a deleted document is one whose latest version is a tombstone. */
export function VersionKeyList({ kind, onPick, deletedOnly = false }: VersionKeyListProps) {
  const found = useVersionKeys(kind);
  const [onlyDeleted, setOnlyDeleted] = useState(deletedOnly);
  if (found.isError) {
    return <p role="alert" className="text-sm text-destructive">{found.error instanceof Error ? found.error.message : String(found.error)}</p>;
  }
  if (!found.isSuccess) {
    return <Spinner className="size-4" />;
  }
  const items = found.data.filter((one) => !onlyDeleted || one.deleted);
  return (
    <div className="flex flex-col gap-2">
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" className="size-4 accent-primary" checked={onlyDeleted} onChange={(event) => setOnlyDeleted(event.target.checked)} />
        Deleted
      </label>
      {items.length === 0 ? <p className="text-sm text-muted-foreground">{onlyDeleted ? "Nothing was deleted." : "No history yet."}</p> : null}
      <ul aria-label="Documents with a history" className="flex flex-col gap-1">
        {items.map((one) => (
          <li key={one.key}>
            <Button type="button" size="sm" variant="ghost" className="w-full justify-start gap-2" onClick={() => onPick(one.key)}>
              <span className="truncate">{one.key}</span>
              <span className="text-xs text-muted-foreground tabular-nums">v{one.latestVersion}</span>
              {one.deleted ? <Badge variant="destructive">deleted</Badge> : null}
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
