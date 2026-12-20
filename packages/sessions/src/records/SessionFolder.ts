import type { Init } from "./Init";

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

export type SessionFolderPrefs = {
  sessionId: string;
  projectFoldersEnabled: boolean;
  seededAt: Date | null;
};

export function newSessionFolderPrefs(init: Init<SessionFolderPrefs, "sessionId">): SessionFolderPrefs {
  return { projectFoldersEnabled: false, seededAt: null, ...init };
}
