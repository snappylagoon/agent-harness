/**
 * Why a task folder could not be removed, or why its branch was kept (docs/PROJECTS.md, "Safety"). The wire value is the string.
 * Some reasons come from an error code (`TASK_FOLDER_ERROR_REASON_BY_CODE` in core); the others only appear in a branch outcome.
 */
export const TaskFolderErrorReason = {
  DetachedHead: "detached_head",
  HeadMoved: "head_moved",
  Dirty: "dirty",
  Unmerged: "unmerged",
  InUse: "in_use",
  Locked: "locked",
  NameTaken: "name_taken",
  PathTooLong: "path_too_long",
  HookRefused: "hook_refused",
  BaseMissing: "base_missing",
  ProtectedPath: "protected_path",
  WriterBusy: "writer_busy",
  FolderMissing: "folder_missing",
} as const;
export type TaskFolderErrorReason = (typeof TaskFolderErrorReason)[keyof typeof TaskFolderErrorReason];
export const TASK_FOLDER_ERROR_REASONS = Object.values(TaskFolderErrorReason) as [TaskFolderErrorReason, ...TaskFolderErrorReason[]];
