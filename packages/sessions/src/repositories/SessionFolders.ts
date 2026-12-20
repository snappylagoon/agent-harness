import type { SessionFolder, SessionFolderPrefs } from "../records";

export interface ISessionFolderRepository {
  list(sessionId: string): Promise<readonly SessionFolder[]>;
  prefs(sessionId: string): Promise<SessionFolderPrefs | null>;
  add(row: SessionFolder): Promise<void>;
  remove(sessionId: string, path: string): Promise<number>;
  setAccess(sessionId: string, path: string, access: string): Promise<number>;
  setProjectFolders(sessionId: string, enabled: boolean): Promise<void>;
  seedOnce(sessionId: string, library: readonly SessionFolder[], now: Date): Promise<boolean>;
}
