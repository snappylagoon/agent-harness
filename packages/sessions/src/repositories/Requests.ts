import type { RequestAttemptState, RequestEventKind, SessionRequest } from "../records";

export type QueuedAttemptQuery = {
  /** The attempt states this page should include; settled attempts and invalid metadata stay out of the scan. */
  readonly states: readonly RequestAttemptState[];
  /** Return requests whose id sorts after this cursor, for stable paging over request ids. */
  readonly afterId?: string | null;
  readonly limit: number;
};

export interface ISessionRequestRepository {
  add(request: SessionRequest): Promise<void>;

  get(requestId: string): Promise<SessionRequest | null>;

  save(request: SessionRequest): Promise<void>;

  move(request: SessionRequest, event: RequestEventKind): Promise<boolean>;

  saveWhileQueued(request: SessionRequest): Promise<boolean>;

  resequence(moved: SessionRequest, seats: readonly { readonly id: string; readonly seq: number }[]): Promise<void>;

  locked(requestId: string): Promise<SessionRequest | null>;

  nextSeq(sessionId: string): Promise<number>;

  byKey(sessionId: string, key: string): Promise<SessionRequest | null>;

  queued(sessionId: string): Promise<readonly SessionRequest[]>;

  /** Targeted recovery scan: queued requests whose delivery attempt is in one of `states`, paged by request id. */
  queuedAttempts(query: QueuedAttemptQuery): Promise<readonly SessionRequest[]>;

  answers(sessionId: string): Promise<readonly SessionRequest[]>;

  steers(sessionId: string): Promise<readonly SessionRequest[]>;

  depth(sessionId: string): Promise<number>;

  ofSession(sessionId: string, options?: { readonly limit?: number }): Promise<readonly SessionRequest[]>;

  appliedTo(sessionId: string, turnId: string): Promise<readonly SessionRequest[]>;

  expired(now: Date, options: { readonly limit: number }): Promise<readonly SessionRequest[]>;

  /**
   * For each given session, when its newest own user message request was persisted (created_at):
   * author_kind user, kind message, leaving out job results, delegate messages and automated input.
   */
  lastUserRequestAt(sessionIds: readonly string[]): Promise<ReadonlyMap<string, Date>>;
}
