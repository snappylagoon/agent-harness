import { SubAgentChip } from "../subagents";
import { STATUS_END, STATUS_ROW, STATUS_START } from "./ComposerCompact";
import { FoldersChip } from "./FoldersChip";
import { TaskFolderChip } from "./TaskFolderChip";

// The row under the composer card, outside it (docs/APP.md, "Composer status row"). Left: the folders the model can reach and the session's workspace. Right: the sub-agents chip
// (only in a started session). Each chip decides for itself whether it renders (no folders, no project, no sub-agents: nothing), and the row is not there when none does.
// The chips keep their own pickers, menus and popovers: they are portalled, so the card's and the row's clipping do not reach them.
export function ComposerStatusRow({ sessionId, onOpenFolders }: { sessionId: string | null; onOpenFolders: () => void }) {
  return (
    <div data-slot="composer-status-row" className={STATUS_ROW}>
      <div className={STATUS_START}>
        <FoldersChip onOpen={onOpenFolders} />
        <TaskFolderChip sessionId={sessionId} />
      </div>
      <div className={STATUS_END}>{sessionId === null ? null : <SubAgentChip sessionId={sessionId} />}</div>
    </div>
  );
}
