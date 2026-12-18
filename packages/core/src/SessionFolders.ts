/**
 * The folders of a chat (docs/specs/2026-12-18-chat-folder-scopes-plan.md): a library for every chat, a list per chat and a project
 * toggle. The wire words are spelled once here. Errors reuse `WorkspaceFolderErrorCode`.
 */

/** The scope of a folder change: the library (every chat) or the one chat. */
export const FolderScope = {
  Global: "global",
  Chat: "chat",
} as const;
export type FolderScope = (typeof FolderScope)[keyof typeof FolderScope];

/** Where a row of a chat's list comes from: `global` when the path is also in the library, else `chat`. */
export const FolderOrigin = {
  Global: "global",
  Chat: "chat",
} as const;
export type FolderOrigin = (typeof FolderOrigin)[keyof typeof FolderOrigin];

/** The method names of the chat folder list. `workspace.folders.*` stays and means the library only. */
export const SessionFolderMethod = {
  List: "session.folders.list",
  Add: "session.folders.add",
  Remove: "session.folders.remove",
  SetAccess: "session.folders.set_access",
  SetProjectFolders: "session.folders.set_project_folders",
} as const;
export type SessionFolderMethod = (typeof SessionFolderMethod)[keyof typeof SessionFolderMethod];
