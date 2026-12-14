import type { Visibility } from "../Access";
import type { Session, SessionMoveKind, SessionState } from "../records";

/**
 * What `ISessionRepository.list` selects. Every field but `limit` narrows the listing when given.
 * `before` is the `(updatedAt, id)` of the last session already read.
 */
export type SessionListQuery = {
  readonly ownerId?: string | null;
  /** The sessions that `visible` allows (all, when none is given). */
  readonly visible?: Visibility | null;
  readonly createdFrom?: Date | null;
  readonly createdTo?: Date | null;
  readonly agentRef?: string | null;
  readonly sessionType?: string | null;
  readonly state?: SessionState | null;
  readonly trigger?: string | null;
  readonly source?: string | null;
  readonly parentSessionId?: string | null;
  /** Only the sessions that have no parent (not a sub-agent's) when true. */
  readonly topLevel?: boolean | null;
  /** Only the sessions bound to this project. */
  readonly projectId?: string | null;
  /** Only the sessions bound to no project when true. */
  readonly noProject?: boolean | null;
  readonly labels?: Readonly<Record<string, string>> | null;
  readonly before?: readonly [Date, string] | null;
  readonly limit: number;
};

/** `ISessionRepository`: sessions, found by identity or listed for an owner. */
export interface ISessionRepository {
  /**
   * The session, or null. `lock: true` holds it until the unit of work ends: one operation at a time per session, which
   * is what a generation, a branch and a resume need so they never interleave.
   */
  get(sessionId: string, options?: { readonly lock?: boolean }): Promise<Session | null>;

  /**
   * `KEY SHARE` on these sessions, in id order, skipping one another unit holds (`lock: true`): the ones held, until the
   * unit of work ends. What a writer of rows that only reference a session takes before it writes them, when it holds
   * those rows already (the embedder's claim): a session an op holds is left, never waited for, so the op (the session,
   * then its rows) and the writer (the rows, then the session's key) never wait on each other.
   */
  holdKeys(sessionIds: readonly string[]): Promise<ReadonlySet<string>>;

  /**
   * The sessions of the owner (any owner, when none is given) that `visible` allows (all, when none is given), created in
   * the range given, most recently active first (`updatedAt`, then `id`, descending), strictly after the
   * `(updatedAt, id)` of `before` when given: at most `limit` of them.
   */
  list(query: SessionListQuery): Promise<readonly Session[]>;

  countOfType(sessionType: string): Promise<number>;

  /**
   * The sessions a session started (its sub-agents'), oldest first; only those of one of its turns when `parentTurnId` is
   * given. No access check: the caller decides who may read them.
   */
  /** The sessions started by any of these (one query), oldest first. */
  childrenOfMany(parentSessionIds: readonly string[]): Promise<readonly Session[]>;
  childrenOf(parentSessionId: string, options?: { readonly parentTurnId?: string | null }): Promise<readonly Session[]>;

  /** The sessions with these ids (those that exist), in one read: the order is not promised. */
  byIds(sessionIds: readonly string[]): Promise<readonly Session[]>;

  /** How many sessions each of these sessions started: one grouped read; a session with none is absent. */
  childCounts(parentSessionIds: readonly string[]): Promise<ReadonlyMap<string, number>>;

  /** The session made for this delivery of an event, in this tenant (default `DEFAULT_TENANT`): the one `addOnce` kept. */
  byKey(trigger: string, source: string | null, key: string, options?: { readonly tenant?: string }): Promise<Session | null>;

  /**
   * Add a session that has an `idempotencyKey`, unless one with the same (tenant, trigger, source, key) exists: false
   * then, and nothing was added. Two units adding the same key at once make one: the second waits for the first to end,
   * and loses.
   */
  addOnce(session: Session): Promise<boolean>;

  add(session: Session): Promise<void>;

  /**
   * Keep the changes made to a session this repository returned, except `state`: only `move` writes it, so a stale copy saved
   * late cannot reopen a closed session or undo a suspension.
   */
  save(session: Session): Promise<void>;

  /**
   * Move the session by `event` (`sessionStep`) as ONE conditional `UPDATE ... WHERE state IN (sessionSources(event))`, stamping
   * `updatedAt`: `true` when it won (the loaded session shows the new state), `false` when the session was not where the event
   * needs it.
   */
  move(session: Session, event: SessionMoveKind): Promise<boolean>;

  /**
   * Set the title and the run that set it (`titleRunId`: a model's run, or a person's rename recorded as a run), in one
   * `UPDATE`. A null title clears it. Whether a title may be replaced is the caller's rule (the title operation's), not the
   * repository's.
   */
  setTitle(sessionId: string, title: string | null, runId: string | null): Promise<void>;

  /** The team of each of these sessions that is `tenant`'s (another tenant's, or none, is left out). */
  teamsOf(tenant: string, sessionIds: readonly string[]): Promise<ReadonlyMap<string, string | null>>;

  /**
   * Set `teamRef` on those of these sessions of `tenant` that have none, in one statement (a team set already, even
   * concurrently, is kept). How many were set.
   */
  fillTeam(tenant: string, sessionIds: readonly string[], teamRef: string): Promise<number>;

  /**
   * The session and everything under it (its timelines, turns, messages, calls, settings, summaries, memory and
   * ratings). A session forked from it keeps its own copy and loses only the pointer back; how many did is returned.
   */
  delete(sessionId: string): Promise<number>;
}
