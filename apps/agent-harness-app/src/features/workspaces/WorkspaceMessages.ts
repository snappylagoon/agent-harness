import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { taskFolderReasonOf } from "@agent-harness/core/TaskFolderErrorReasons";
import { TaskFolderErrorReason } from "@agent-harness/protocol/TaskFolderErrorReason";

export const TASK_FOLDER_REASON_MESSAGES: Readonly<Record<TaskFolderErrorReason, string>> = {
  [TaskFolderErrorReason.DetachedHead]: "The folder had a detached HEAD. Its commits were saved on a preserved branch.",
  [TaskFolderErrorReason.HeadMoved]: "The branch moved since the folder was made.",
  [TaskFolderErrorReason.Dirty]: "The folder has uncommitted changes or ignored files with no copy.",
  [TaskFolderErrorReason.Unmerged]: "The branch has commits that no other branch has.",
  [TaskFolderErrorReason.InUse]: "A session or a terminal uses this folder.",
  [TaskFolderErrorReason.Locked]: "The worktree is locked.",
  [TaskFolderErrorReason.NameTaken]: "A workspace with this name exists",
  [TaskFolderErrorReason.PathTooLong]: "The folder path is too long. Use a shorter name.",
  [TaskFolderErrorReason.HookRefused]: "A git hook refused the change.",
  [TaskFolderErrorReason.BaseMissing]: "The base branch or commit does not exist.",
  [TaskFolderErrorReason.ProtectedPath]: "This path is protected and cannot be removed.",
  [TaskFolderErrorReason.WriterBusy]: "Another writer is changing this workspace. Try again soon.",
  [TaskFolderErrorReason.FolderMissing]: "The workspace is not on disk.",
};

export interface WorkspaceErrorLike {
  readonly code?: string;
  readonly message: string;
}

export function workspaceErrorMessage(error: WorkspaceErrorLike): string {
  if (error.code === AiErrorCode.WorkspaceNameInvalid) return error.message;
  const reason = taskFolderReasonOf(error.code);
  return reason === null ? error.message : TASK_FOLDER_REASON_MESSAGES[reason];
}
