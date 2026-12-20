import { TaskFolderErrorReason } from "@agent-harness/protocol";

import { AiErrorCode } from "./ErrorCodes";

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

export function taskFolderReasonOf(code: string | undefined): TaskFolderErrorReason | null {
  return code === undefined ? null : (TASK_FOLDER_ERROR_REASON_BY_CODE[code] ?? null);
}
