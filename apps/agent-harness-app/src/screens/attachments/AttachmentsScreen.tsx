import { useState } from "react";

import { AttachmentsPanel } from "../../features/attachments/AttachmentsPanel";
import { useUploadQueue } from "../../features/attachments/useUploadQueue";
import { SessionSelect, useChosenSession } from "../../features/sessions/SessionSelect";
import { hashParam } from "../../lib/Hash";

// Screen 4: the files of a session. The session is the one chosen here (or `?session=`); the panel under it (drop zone, upload queue, files, delete)
// is the same one the chat's attachments dialog shows. Open a file to read its pages, slides or sheets.

export function AttachmentsScreen() {
  const [chosen, setChosen] = useState<string | null>(null);
  const sessionId = useChosenSession(chosen, hashParam("session"));
  const queue = useUploadQueue(sessionId);
  return (
    <div className="flex flex-col gap-4">
      <header className="flex items-center gap-3">
        <h2 className="text-lg font-semibold">Attachments</h2>
        <SessionSelect value={sessionId} onChange={setChosen} />
      </header>
      <AttachmentsPanel sessionId={sessionId} queue={queue} />
    </div>
  );
}
