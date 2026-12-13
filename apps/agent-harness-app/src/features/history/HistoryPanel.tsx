import type { QueryKey } from "@tanstack/react-query";
import { useState } from "react";

import { Spinner } from "@/components/ui/spinner";

import { comparisonOf, latestOf, refusalOf, restoreBlock, toggleSelection } from "./History";
import type { HistoryRestore, HistoryRow, HistorySource } from "./History";
import { RestoreDialog } from "./RestoreDialog";
import { VersionCompare } from "./VersionCompare";
import { VersionList } from "./VersionList";
import { useVersionRows } from "./useVersions";

// What a host places: the list of versions, the compare of the picked ones and the restore dialog, for one document. The host passes a source (`documentSource`,
// `sessionSettingsSource`, `typeSettingsSource`) and the query keys of the entity that owns the document, which are read again after a restore.

export type HistoryPanelProps = {
  readonly source: HistorySource;
  readonly invalidate?: readonly QueryKey[];
  /** The host's reason a version cannot be restored (an MCP snapshot that is redacted or stdio); null or absent: the version's own flags decide. */
  readonly disabledReason?: (row: HistoryRow) => string | null;
  readonly onRestored?: (result: HistoryRestore) => void;
};

export function HistoryPanel({ source, invalidate, disabledReason, onRestored }: HistoryPanelProps) {
  const found = useVersionRows(source);
  const [selected, setSelected] = useState<number[]>([]);
  const [restoring, setRestoring] = useState<number | null>(null);
  if (found.isError) {
    return <p role="alert" className="text-sm text-destructive">{refusalOf(found.error)}</p>;
  }
  if (!found.isSuccess) {
    return <Spinner className="size-4" />;
  }
  const rows = found.data;
  const latest = latestOf(rows);
  const comparison = comparisonOf(selected);
  const target = rows.find((row) => row.version === restoring);
  return (
    <div className="flex flex-col gap-3">
      <VersionList rows={rows} selected={selected} onToggle={(version) => setSelected(toggleSelection(selected, version))} onRestore={(row) => setRestoring(row.version)} />
      {comparison === null ? (
        <p className="text-sm text-muted-foreground">Pick a version to compare it with the current one, or two to compare them.</p>
      ) : (
        <VersionCompare source={source} from={comparison.from} to={comparison.to} />
      )}
      <RestoreDialog
        source={source}
        version={restoring}
        expectedVersion={latest}
        disabledReason={target === undefined ? null : restoreBlock(target, latest, disabledReason?.(target))}
        invalidate={invalidate}
        onClose={() => setRestoring(null)}
        onRestored={(result) => {
          setSelected([]);
          onRestored?.(result);
        }}
      />
    </div>
  );
}
