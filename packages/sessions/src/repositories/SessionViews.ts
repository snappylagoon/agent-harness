import type { SessionView } from "../records";

/** `ISessionViewRepository`: when each viewer last opened each session (`records/SessionView.ts`). Primary key `(tenant, sessionId, viewerId)`. */
export interface ISessionViewRepository {
  /** Set the viewer's `viewedAt` of the session, inserting the row when there is none. */
  upsert(view: SessionView): Promise<void>;

  /** The viewer's rows of these sessions, in one query (a session never viewed has none). */
  ofSessions(tenant: string, viewerId: string, sessionIds: readonly string[]): Promise<readonly SessionView[]>;
}
