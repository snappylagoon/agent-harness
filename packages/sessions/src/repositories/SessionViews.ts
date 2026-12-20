import type { SessionView } from "../records";

export interface ISessionViewRepository {
  upsert(view: SessionView): Promise<void>;

  ofSessions(tenant: string, viewerId: string, sessionIds: readonly string[]): Promise<readonly SessionView[]>;
}
