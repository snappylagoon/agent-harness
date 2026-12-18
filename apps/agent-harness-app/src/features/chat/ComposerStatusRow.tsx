import { SubAgentChip } from "../subagents";
import { STATUS_END, STATUS_ROW, STATUS_START } from "./ComposerCompact";
import { FoldersChip } from "./FoldersChip";
import { GitBranchChip } from "./GitBranchChip";
import { TaskFolderChip } from "./TaskFolderChip";

// The row under the composer card, outside it (docs/APP.md, "Composer status row"). Left: the folders the model can reach, the session's workspace and the git branch it works on. Right: the sub-agents chip
// (only in a started session). Each chip decides for itself whether it renders (no folders, no project, no git repo, no sub-agents: nothing), and the row is not there when none does.
// The chips keep their own pickers, menus and popovers: they are portalled, so the card's and the row's clipping do not reach them.
export function ComposerStatusRow({ sessionId, running, onOpenFolders }: { sessionId: string | null; running: boolean; onOpenFolders: () => void }) {
  return (
    <div data-slot="composer-status-row" className={STATUS_ROW}>
      <div className={STATUS_START}>
        <FoldersChip sessionId={sessionId} onOpen={onOpenFolders} />
        <TaskFolderChip sessionId={sessionId} />
        <GitBranchChip sessionId={sessionId} running={running} />
      </div>
      <div className={STATUS_END}>{sessionId === null ? null : <SubAgentChip sessionId={sessionId} />}</div>
    </div>
  );
}
