import { Suspense, lazy } from "react";

import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useLast } from "./SessionDialogs";

// The settings of one session, in a dialog (from the chat header, or from a row's menu). The dialog is a shell here and the editor is its own
// chunk (`SessionSettingsBody`: the sections of the session types editor, the branches, the details and the usage), loaded when the dialog
// first opens, so none of it is in the entry chunk.

const Body = lazy(() => import("./SessionSettingsBody").then((module) => ({ default: module.SessionSettingsBody })));

export type SessionSettingsProps = {
  readonly sessionId: string | null;
  readonly onClose: () => void;
  /** The branch the chat shows now, and how to show another (the chat's own state); the row's menu has none, so it lists the branches without Show. */
  readonly shownTimelineId?: string | null;
  readonly onShowTimeline?: (timelineId: string) => void;
};

export function SessionSettingsDialog({ sessionId, onClose, shownTimelineId = null, onShowTimeline }: SessionSettingsProps) {
  const shown = useLast(sessionId);
  return (
    <Dialog open={sessionId !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col gap-0 p-0 sm:max-w-2xl" aria-describedby="session-settings-help">
        {shown === null ? null : (
          <Suspense fallback={<Skeleton className="m-6 h-48" aria-label="Loading session" role="status" />}>
            <Body key={shown} sessionId={shown} onClose={onClose} shownTimelineId={shownTimelineId} {...(onShowTimeline === undefined ? {} : { onShowTimeline })} />
          </Suspense>
        )}
      </DialogContent>
    </Dialog>
  );
}
