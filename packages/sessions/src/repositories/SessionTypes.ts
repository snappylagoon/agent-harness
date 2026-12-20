import type { SessionType, SessionTypeSettings } from "../records";

export interface ISessionTypeRepository {
  get(code: string): Promise<SessionType | null>;

  list(options?: { readonly activeOnly?: boolean }): Promise<readonly SessionType[]>;

  add(sessionType: SessionType): Promise<void>;

  ensure(sessionType: SessionType): Promise<void>;

  save(sessionType: SessionType): Promise<void>;

  delete(code: string): Promise<void>;

  latestSettings(code: string): Promise<SessionTypeSettings | null>;

  latestSettingsOfAll(): Promise<ReadonlyMap<string, SessionTypeSettings>>;

  settingsVersions(code: string): Promise<readonly SessionTypeSettings[]>;

  addSettings(settings: SessionTypeSettings): Promise<void>;
}
