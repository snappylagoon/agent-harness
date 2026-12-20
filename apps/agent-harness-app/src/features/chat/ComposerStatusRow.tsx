import { SubAgentChip } from "../subagents";
import { STATUS_END, STATUS_ROW, STATUS_START } from "./ComposerCompact";
import { FoldersChip } from "./FoldersChip";
import { GitBranchChip } from "./GitBranchChip";
import { TaskFolderChip } from "./TaskFolderChip";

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
