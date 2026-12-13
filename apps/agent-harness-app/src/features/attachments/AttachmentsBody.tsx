import { ArrowLeftIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

import { AttachmentsPanel } from "./AttachmentsPanel";
import { FilePanel } from "./FilePanel";
import type { UploadQueue } from "./useUploadQueue";

// The body of the chat's attachments dialog (its own chunk, loaded when the dialog first opens): the session's files, or one of them open at a part
// with a Back button. Which file and part is open is state here, so nothing navigates and the chat stays where it is.

export function AttachmentsBody({ sessionId, queue }: { sessionId: string; queue: UploadQueue }) {
  const [open, setOpen] = useState<{ fileId: string; unit: number } | null>(null);
  return (
    <>
      <DialogHeader className="border-b px-6 pt-6 pb-4">
        <DialogTitle>Attachments</DialogTitle>
        <DialogDescription id="attachments-help">The files of this session: add some, read what was extracted from them, or delete them.</DialogDescription>
      </DialogHeader>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4" data-slot="attachments-body">
        {open === null ? (
          <AttachmentsPanel sessionId={sessionId} queue={queue} embedded onOpenFile={(fileId) => setOpen({ fileId, unit: 0 })} />
        ) : (
          <FilePanel
            key={open.fileId}
            fileId={open.fileId}
            unit={open.unit}
            onUnit={(unit) => setOpen({ fileId: open.fileId, unit })}
            leading={() => (
              <Button variant="outline" size="sm" onClick={() => setOpen(null)}>
                <ArrowLeftIcon data-icon="inline-start" />
                Back
              </Button>
            )}
          />
        )}
      </div>
    </>
  );
}
