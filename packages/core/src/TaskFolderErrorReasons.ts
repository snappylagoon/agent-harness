import { TaskFolderErrorReason } from "@agent-harness/protocol";

import { AiErrorCode } from "./ErrorCodes";

/**
 * The reason of each task folder error code. Reasons with no code (`detached_head`, `head_moved`, `locked`, `name_taken`) are
 * not listed: they only appear in a branch outcome. `workspace_name_invalid` is a bad name, not a taken one, so it is unmapped.
 * `worktree_at_risk` (ignored files with no copy) is a kind of dirty folder.
 */
export const TASK_FOLDER_ERROR_REASON_BY_CODE: Readonly<Record<string, TaskFolderErrorReason>> = {
  [AiErrorCode.WorktreeDirty]: TaskFolderErrorReason.Dirty,
  [AiErrorCode.WorktreeAtRisk]: TaskFolderErrorReason.Dirty,
  [AiErrorCode.WorktreeUnmerged]: TaskFolderErrorReason.Unmerged,
  [AiErrorCode.WorktreeInUse]: TaskFolderErrorReason.InUse,
  [AiErrorCode.WorktreeHookRefused]: TaskFolderErrorReason.HookRefused,
  [AiErrorCode.BaseMissing]: TaskFolderErrorReason.BaseMissing,
  [AiErrorCode.PathTooLong]: TaskFolderErrorReason.PathTooLong,
  [AiErrorCode.ProtectedPath]: TaskFolderErrorReason.ProtectedPath,
  [AiErrorCode.TaskFolderWriterBusy]: TaskFolderErrorReason.WriterBusy,
  [AiErrorCode.TaskFolderMissing]: TaskFolderErrorReason.FolderMissing,
  [AiErrorCode.WorktreeNotFound]: TaskFolderErrorReason.FolderMissing,
};

/** The reason of an error code, or null when the code has none. */
export function taskFolderReasonOf(code: string | undefined): TaskFolderErrorReason | null {
  return code === undefined ? null : (TASK_FOLDER_ERROR_REASON_BY_CODE[code] ?? null);
}
