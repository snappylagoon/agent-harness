import type { Init } from "./Init";

/** One folder of a chat's list (`session_folders`). `pathKey` is the path lowercased: the key `(sessionId, pathKey)` makes the path case-insensitive. */
export type SessionFolder = {
  sessionId: string;
  path: string;
  pathKey: string;
  access: string;
  position: number;
  createdAt: Date;
};

export function newSessionFolder(init: Init<SessionFolder, "sessionId" | "path" | "access">): SessionFolder {
  return { pathKey: init.path.toLowerCase(), position: 0, createdAt: new Date(), ...init };
}

/** The flag and the seed mark of a chat (`session_folder_prefs`). `seededAt` is null until the library was copied. */
export type SessionFolderPrefs = {
  sessionId: string;
  projectFoldersEnabled: boolean;
  seededAt: Date | null;
};

export function newSessionFolderPrefs(init: Init<SessionFolderPrefs, "sessionId">): SessionFolderPrefs {
  return { projectFoldersEnabled: false, seededAt: null, ...init };
}
