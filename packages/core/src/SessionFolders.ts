
export const FolderScope = {
  Global: "global",
  Chat: "chat",
} as const;
export type FolderScope = (typeof FolderScope)[keyof typeof FolderScope];

export const FolderOrigin = {
  Global: "global",
  Chat: "chat",
} as const;
export type FolderOrigin = (typeof FolderOrigin)[keyof typeof FolderOrigin];

export const SessionFolderMethod = {
  List: "session.folders.list",
  Add: "session.folders.add",
  Remove: "session.folders.remove",
  SetAccess: "session.folders.set_access",
  SetProjectFolders: "session.folders.set_project_folders",
} as const;
export type SessionFolderMethod = (typeof SessionFolderMethod)[keyof typeof SessionFolderMethod];
