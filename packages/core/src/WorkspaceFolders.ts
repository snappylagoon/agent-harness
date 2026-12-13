/**
 * What a folder given to the file tools is refused with (docs/PLUGINS.md, "Folders you add"). The host and the protocol share these words, so they are spelled
 * once here. Each is a row of the protocol's error table (`packages/protocol/src/wire/Errors.ts`).
 */
export const WorkspaceFolderErrorCode = {
  /** The path is not an absolute folder that exists, is a whole drive, or holds keys or credentials by its name. */
  Invalid: "workspace_folder_invalid",
  /** The folder is not in the list (a removal of one that was never added). */
  NotFound: "workspace_folder_not_found",
  /** The caller may add the folder but not with `full` access: that, like running without asking, is an operator's. */
  Forbidden: "workspace_folder_forbidden",
  /** The host keeps no list of folders (no file tools are mounted, or no file for the list was given). */
  NotConfigured: "workspace_folders_not_configured",
} as const;
export type WorkspaceFolderErrorCode = (typeof WorkspaceFolderErrorCode)[keyof typeof WorkspaceFolderErrorCode];
