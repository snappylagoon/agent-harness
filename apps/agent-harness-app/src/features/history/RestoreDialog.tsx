import type { QueryKey } from "@tanstack/react-query";
import { useState } from "react";

import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";

import { notifySuccess } from "../../lib/Toast";
import { refusalOf } from "./History";
import type { HistoryRestore, HistorySource } from "./History";
import { VersionCompare } from "./VersionCompare";
import { useRestore } from "./useVersions";

// Restore one old version as a new one. The dialog shows what would change (version against the current one), takes a note, and passes the newest version the
// list showed as `expectedVersion`, so a document changed in the meantime is refused (`version_conflict`) instead of overwritten. The refusal of the host stays in
// the dialog, with its code; the dialog closes only on success.

export type RestoreDialogProps = {
  readonly source: HistorySource;
  /** The version to put back; null keeps the dialog closed. */
  readonly version: number | null;
  /** The newest version the list showed. */
  readonly expectedVersion: number;
  /** Restore is disabled and this says why (a redacted or stdio MCP snapshot, a purged version). */
  readonly disabledReason?: string | null;
  /** The owning entity's query keys: read again after a restore, with the history's own. */
  readonly invalidate?: readonly QueryKey[];
  readonly onClose: () => void;
  readonly onRestored?: (result: HistoryRestore) => void;
};

export function RestoreDialog({ source, version, expectedVersion, disabledReason = null, invalidate = [], onClose, onRestored }: RestoreDialogProps) {
  return (
    <AlertDialog open={version !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <AlertDialogContent className="max-h-[85vh] overflow-y-auto data-[size=default]:sm:max-w-2xl">
        {version === null ? null : <Body source={source} version={version} expectedVersion={expectedVersion} disabledReason={disabledReason} invalidate={invalidate} onClose={onClose} onRestored={onRestored} />}
      </AlertDialogContent>
    </AlertDialog>
  );
}

type BodyProps = Omit<RestoreDialogProps, "version" | "disabledReason"> & { readonly version: number; readonly disabledReason: string | null };

function Body({ source, version, expectedVersion, disabledReason, invalidate, onClose, onRestored }: BodyProps) {
  const [note, setNote] = useState("");
  const restore = useRestore(source, invalidate, (result) => {
    notifySuccess(result.changed ? `Restored v${result.restoredFrom} as v${result.version}` : `v${result.restoredFrom} is already the current content`);
    onRestored?.(result);
    onClose();
  });
  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>Restore version {version}?</AlertDialogTitle>
        <AlertDialogDescription>It is written back as a new version, through the same checks as a save. Nothing is lost: the current version stays in the history.</AlertDialogDescription>
      </AlertDialogHeader>
      <VersionCompare source={source} from={version} to="latest" />
      <label className="flex flex-col gap-1 text-sm">
        Note (optional)
        <Input value={note} maxLength={500} onChange={(event) => setNote(event.target.value)} />
      </label>
      {disabledReason === null ? null : <p role="note" className="text-sm text-muted-foreground">{disabledReason}</p>}
      {restore.isError ? <p role="alert" className="text-sm text-destructive">{refusalOf(restore.error)}</p> : null}
      <AlertDialogFooter>
        <AlertDialogCancel>Cancel</AlertDialogCancel>
        <Button
          type="button"
          disabled={disabledReason !== null || restore.isPending}
          onClick={() => restore.mutate({ version, expectedVersion, ...(note.trim() === "" ? {} : { note: note.trim() }) })}
        >
          {restore.isPending ? <Spinner className="mr-1 size-3.5" /> : null}
          Restore
        </Button>
      </AlertDialogFooter>
    </>
  );
}
