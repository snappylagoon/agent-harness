export const WorkspaceFolderErrorCode = {
  Invalid: "workspace_folder_invalid",
  NotFound: "workspace_folder_not_found",
  Forbidden: "workspace_folder_forbidden",
  NotConfigured: "workspace_folders_not_configured",
} as const;
export type WorkspaceFolderErrorCode = (typeof WorkspaceFolderErrorCode)[keyof typeof WorkspaceFolderErrorCode];
