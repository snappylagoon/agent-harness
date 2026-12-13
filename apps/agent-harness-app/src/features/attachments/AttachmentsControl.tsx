import { PaperclipIcon } from "lucide-react";
import { Suspense, lazy } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";

import { Tip } from "../sidebar/Tip";
import { useSessionFiles } from "./useSessionFiles";
import { useUploadQueue } from "./useUploadQueue";

// The chat header's Attachments button and the dialog it opens. The dialog is a shell here and its body is its own chunk (`AttachmentsBody`, the
// same panels as the Attachments screen), loaded when the dialog first opens, so none of it is in the entry chunk. The upload queue lives here, so
// it survives closing the dialog. The count on the button is the session's files, from the query the panel uses.

const Body = lazy(() => import("./AttachmentsBody").then((module) => ({ default: module.AttachmentsBody })));

/** Fully controlled: the screen owns whether the dialog is open (it is one of its overlays), so the button and the composer's "+" menu open the same one. */
export function AttachmentsControl({ sessionId, open, onOpenChange: setOpen }: { sessionId: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const queue = useUploadQueue(sessionId);
  const { files } = useSessionFiles(sessionId);
  return (
    <>
      <Tip label="Attachments" side="bottom">
        <Button variant="outline" size={files.length === 0 ? "icon-sm" : "sm"} aria-label={files.length === 0 ? "Attachments" : `Attachments, ${files.length}`} aria-haspopup="dialog" onClick={() => setOpen(true)}>
          <PaperclipIcon />
          {files.length === 0 ? null : <Badge variant="secondary">{files.length}</Badge>}
        </Button>
      </Tip>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col gap-0 p-0 sm:max-w-3xl" aria-describedby="attachments-help">
          <Suspense fallback={<Skeleton className="m-6 h-48" aria-label="Loading attachments" role="status" />}>
            <Body sessionId={sessionId} queue={queue} />
          </Suspense>
        </DialogContent>
      </Dialog>
    </>
  );
}
