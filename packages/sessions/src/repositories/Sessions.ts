import type { Visibility } from "../Access";
import type { Session, SessionMoveKind, SessionState } from "../records";

export type SessionListQuery = {
  readonly ownerId?: string | null;
  readonly visible?: Visibility | null;
  readonly createdFrom?: Date | null;
  readonly createdTo?: Date | null;
  readonly agentRef?: string | null;
  readonly sessionType?: string | null;
  readonly state?: SessionState | null;
  readonly trigger?: string | null;
  readonly source?: string | null;
  readonly parentSessionId?: string | null;
  readonly topLevel?: boolean | null;
  readonly projectId?: string | null;
  readonly noProject?: boolean | null;
  readonly labels?: Readonly<Record<string, string>> | null;
  readonly before?: readonly [Date, string] | null;
  readonly limit: number;
};

export interface ISessionRepository {
  get(sessionId: string, options?: { readonly lock?: boolean }): Promise<Session | null>;

  holdKeys(sessionIds: readonly string[]): Promise<ReadonlySet<string>>;

  list(query: SessionListQuery): Promise<readonly Session[]>;

  countOfType(sessionType: string): Promise<number>;

  childrenOfMany(parentSessionIds: readonly string[]): Promise<readonly Session[]>;
  childrenOf(parentSessionId: string, options?: { readonly parentTurnId?: string | null }): Promise<readonly Session[]>;

  byIds(sessionIds: readonly string[]): Promise<readonly Session[]>;

  childCounts(parentSessionIds: readonly string[]): Promise<ReadonlyMap<string, number>>;

  byKey(trigger: string, source: string | null, key: string, options?: { readonly tenant?: string }): Promise<Session | null>;

  addOnce(session: Session): Promise<boolean>;

  add(session: Session): Promise<void>;

  save(session: Session): Promise<void>;

  move(session: Session, event: SessionMoveKind): Promise<boolean>;

  setTitle(sessionId: string, title: string | null, runId: string | null): Promise<void>;

  teamsOf(tenant: string, sessionIds: readonly string[]): Promise<ReadonlyMap<string, string | null>>;

  fillTeam(tenant: string, sessionIds: readonly string[], teamRef: string): Promise<number>;

  delete(sessionId: string): Promise<number>;
}
