import type { SessionFolder, SessionFolderPrefs } from "../records";

/**
 * `ISessionFolderRepository`: the folder list of a chat and its project-folders flag (`records/SessionFolder.ts`). The path is
 * compared case-insensitively (`pathKey`). Every write that changes a row appends `session.folders_changed` in the unit's transaction.
 */
export interface ISessionFolderRepository {
  /** The chat's folders in `position`, then `createdAt` order. */
  list(sessionId: string): Promise<readonly SessionFolder[]>;
  /** The chat's flag and seed mark; null when the chat has no row yet. */
  prefs(sessionId: string): Promise<SessionFolderPrefs | null>;
  /** Insert the folder, or replace the access and position of the row with the same path (any case). */
  add(row: SessionFolder): Promise<void>;
  /** Delete the folder by path (any case): how many rows went. */
  remove(sessionId: string, path: string): Promise<number>;
  /** Change the access of the folder by path (any case): how many rows changed. */
  setAccess(sessionId: string, path: string, access: string): Promise<number>;
  /** Set the flag; creates the prefs row when absent. */
  setProjectFolders(sessionId: string, enabled: boolean): Promise<void>;
  /**
   * Copy the library rows into the chat once. Idempotent: it locks or inserts the prefs row, and when `seededAt` is null it
   * inserts the rows (a path already there is skipped) and sets `seededAt`; otherwise it does nothing. True when it copied.
   */
  seedOnce(sessionId: string, library: readonly SessionFolder[], now: Date): Promise<boolean>;
}
