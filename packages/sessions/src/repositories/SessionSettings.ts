import type { SessionSettings } from "../records";

/** `ISessionSettingsRepository`: a session's own settings layer, append-only like a type's (a change is a new version). */
export interface ISessionSettingsRepository {
  /** The latest version of the session's layer, or null while it has none (it runs with its type's). */
  latest(sessionId: string): Promise<SessionSettings | null>;

  /** Every version, newest first. */
  versions(sessionId: string): Promise<readonly SessionSettings[]>;

  /** Append a version. A settings row is never updated. */
  add(settings: SessionSettings): Promise<void>;
}
