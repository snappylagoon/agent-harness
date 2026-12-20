import type { SessionSettings } from "../records";

export interface ISessionSettingsRepository {
  latest(sessionId: string): Promise<SessionSettings | null>;

  versions(sessionId: string): Promise<readonly SessionSettings[]>;

  add(settings: SessionSettings): Promise<void>;
}
