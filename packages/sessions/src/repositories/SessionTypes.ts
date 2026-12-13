import type { SessionType, SessionTypeSettings } from "../records";

/** `ISessionTypeRepository`: the kinds of session (chat, goal, scheduled, evaluation) and their settings versions. */
export interface ISessionTypeRepository {
  get(code: string): Promise<SessionType | null>;

  list(options?: { readonly activeOnly?: boolean }): Promise<readonly SessionType[]>;

  add(sessionType: SessionType): Promise<void>;

  /** Add the type unless one of that code exists: two units that both ensure it at once both succeed (an upsert that keeps what is there). */
  ensure(sessionType: SessionType): Promise<void>;

  /** Keep the changes made to a type this repository returned. */
  save(sessionType: SessionType): Promise<void>;

  /** The type and its settings versions. Refused by the service while a session is of the type. */
  delete(code: string): Promise<void>;

  latestSettings(code: string): Promise<SessionTypeSettings | null>;

  /** The latest settings version of every type that has one, by code: two statements whatever the number of types. */
  latestSettingsOfAll(): Promise<ReadonlyMap<string, SessionTypeSettings>>;

  /** Every version, newest first. */
  settingsVersions(code: string): Promise<readonly SessionTypeSettings[]>;

  /** Append a version. A settings row is never updated. */
  addSettings(settings: SessionTypeSettings): Promise<void>;
}
