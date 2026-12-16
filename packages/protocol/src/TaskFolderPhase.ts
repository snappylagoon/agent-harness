/**
 * The life phase of a task folder (docs/PROJECTS.md, "Lifecycle"). The wire value is the string. The reducer that moves a folder
 * between phases is `packages/sessions/src/services/TaskFolderState.ts`.
 */
export const TaskFolderPhase = {
  Creating: "creating",
  Ready: "ready",
  RollingBack: "rolling_back",
  Removing: "removing",
  Missing: "missing",
} as const;
export type TaskFolderPhase = (typeof TaskFolderPhase)[keyof typeof TaskFolderPhase];
export const TASK_FOLDER_PHASES = Object.values(TaskFolderPhase) as [TaskFolderPhase, ...TaskFolderPhase[]];
