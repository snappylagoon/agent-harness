import type { RequestEventKind, SessionRequest } from "../records";

/** `ISessionRequestRepository`: what was asked of a busy session, in the order it was asked. */
export interface ISessionRequestRepository {
  add(request: SessionRequest): Promise<void>;

  get(requestId: string): Promise<SessionRequest | null>;

  /** Keep the changes made to a request, except `state`: only `move` writes it (a stale copy cannot revive a withdrawn request). */
  save(request: SessionRequest): Promise<void>;

  /**
   * Move the request by `event` (`requestStep`), writing its other columns (the outcome: `appliedToTurnId`, `coalescedIntoId`,
   * `reason`) with it, as ONE conditional `UPDATE ... WHERE state = queued`: `true` when it won, `false` when the request had
   * already ended (withdrawn, expired, applied ...): nothing was written.
   */
  move(request: SessionRequest, event: RequestEventKind): Promise<boolean>;

  /**
   * Write the request's columns (its `options`) only while it is still `queued`, in one statement: `false` when it ended first.
   * The heartbeat's way to mark a steer taken without racing a withdraw.
   */
  saveWhileQueued(request: SessionRequest): Promise<boolean>;

  /**
   * The request, read again and locked until the unit of work ends (`withdraw_request`: against the turn taking a steer
   * at the same moment).
   */
  locked(requestId: string): Promise<SessionRequest | null>;

  /**
   * The next place in the session's queue: one more than the last ever given, so the order is gapless. The caller holds
   * the session's lock (`load_session(lock=True)`), which is what makes two sends take turns.
   */
  nextSeq(sessionId: string): Promise<number>;

  /** The request this idempotency key already made, if one did. */
  byKey(sessionId: string, key: string): Promise<SessionRequest | null>;

  /** The requests still waiting, in `seq` order: messages and steers, never an answer. */
  queued(sessionId: string): Promise<readonly SessionRequest[]>;

  /** The answers waiting for the turn that holds what they answer (`answer_turn`), in `seq` order. */
  answers(sessionId: string): Promise<readonly SessionRequest[]>;

  /**
   * The queued steers (`inject`, `redirect`), in `seq` order: what the process running the turn takes up, and applies.
   * Each is locked until the unit of work ends, and one locked already (being withdrawn) is skipped this time.
   */
  steers(sessionId: string): Promise<readonly SessionRequest[]>;

  /** How many are waiting. */
  depth(sessionId: string): Promise<number>;

  /** Every request, whatever became of it, newest first: the answer to "what happened to what I sent" (`limit`: 200). */
  ofSession(sessionId: string, options?: { readonly limit?: number }): Promise<readonly SessionRequest[]>;

  /** Queued requests past their `expiresAt`, oldest first, each locked until the unit of work ends. */
  expired(now: Date, options: { readonly limit: number }): Promise<readonly SessionRequest[]>;
}
