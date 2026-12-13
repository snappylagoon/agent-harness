import type { QueryKey } from "@tanstack/react-query";

import type { ConfigDocumentKind } from "@agent-harness/client-sdk";

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

import { HistoryPanel } from "../history/HistoryPanel";
import type { HistoryRestore, HistoryRow } from "../history/History";
import { useDocumentSource } from "../history/useVersions";

// A history panel in a dialog, for a host that has no room for it inline (an agent, a skill or an MCP server of a list). The panel is the shared one
// (`features/history`); this only gives it a title, a way to close and the document it reads.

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
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>Every version this document had. Pick one to compare it with the current one; restoring writes it back as a new version.</DialogDescription>
        </DialogHeader>
        <HistoryPanel source={source} invalidate={invalidate} disabledReason={disabledReason} onRestored={onRestored} />
      </DialogContent>
    </Dialog>
  );
}
