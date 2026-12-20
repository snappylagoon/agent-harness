import type { QueryKey } from "@tanstack/react-query";

import type { ConfigDocumentKind } from "@agent-harness/client-sdk";

import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

import { HistoryPanel } from "../history/HistoryPanel";
import type { HistoryRestore, HistoryRow } from "../history/History";
import { useDocumentSource } from "../history/useVersions";


export type HistoryDialogProps = {
  readonly kind: ConfigDocumentKind;
  readonly documentKey: string;
  readonly title: string;
  readonly invalidate?: readonly QueryKey[];
  readonly disabledReason?: (row: HistoryRow) => string | null;
  readonly onRestored?: (result: HistoryRestore) => void;
  readonly onClose: () => void;
};

export function HistoryDialog({ kind, documentKey, title, invalidate, disabledReason, onRestored, onClose }: HistoryDialogProps) {
  const source = useDocumentSource(kind, documentKey);
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent scrollable showCloseButton={false} className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>Every version this document had. Pick one to compare it with the current one; restoring writes it back as a new version.</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <HistoryPanel source={source} invalidate={invalidate} disabledReason={disabledReason} onRestored={onRestored} />
        </DialogBody>
        <DialogFooter showCloseButton />
      </DialogContent>
    </Dialog>
  );
}
