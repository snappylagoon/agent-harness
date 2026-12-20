import type { Visibility } from "../Access";
import type { SessionTurn, SessionTurnState, TurnEvent } from "../records";

/** What a session has used so far, over every turn on every branch: what its `limits` are measured against. */
export type SessionUsage = {
  readonly turns: number;
  /** TOKENS USED: input plus output tokens of every call, as the turns closed with them (cache tokens are counted apart). */
  readonly tokens: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  /** A decimal string: the priced turns only; an unpriced turn is not $0, it is counted in `unpricedTurns`. */
  readonly costUsd: string;
  /** Turns that ended with no price. */
  readonly unpricedTurns: number;
};

export function sessionUsage(init: Partial<SessionUsage> = {}): SessionUsage {
  return { turns: 0, tokens: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: "0", unpricedTurns: 0, ...init };
}

/** What a usage report is grouped by: a column of the session, or one of its labels (`labelKey` says which). */
export const UsageGroup = {
  /** One row: the total. */
  None: "none",
  Owner: "owner",
  Agent: "agent",
  Type: "type",
  Trigger: "trigger",
  Source: "source",
  Harness: "harness",
  Label: "label",
} as const;
export type UsageGroup = (typeof UsageGroup)[keyof typeof UsageGroup];

/** Which sessions a total is over: those `visible` allows, narrowed by the rest. */
export type UsageFilter = {
  readonly visible?: Visibility | null;
  readonly ownerId?: string | null;
  readonly agentRef?: string | null;
  readonly sessionType?: string | null;
  readonly trigger?: string | null;
  readonly source?: string | null;
  readonly labels?: Readonly<Record<string, string>>;
};

export type UsageRow = {
  /** The group; null for the total, or for sessions with no such label. */
  readonly key: string | null;
  /** Distinct sessions that had a turn in the window. */
  readonly sessions: number;
  readonly turns: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** A decimal string: priced turns only: an unpriced turn is not $0, it is counted in `unpricedTurns`. */
  readonly costUsd: string;
  /** Turns that ended with no price. */
  readonly unpricedTurns: number;
};

export type TurnLiveness = {
  readonly state: SessionTurnState;
  /** Set when a cancel was asked for. */
  readonly cancelReason: string | null;
};

/** `ISessionTurnRepository`: turns, written once at `running` and closed once from the run's return value. */
export interface ISessionTurnRepository {
  /** Announce a request for a person in the same transaction as its journal event. */
  personAsked(turn: SessionTurn, kind: "question" | "approval", askId: string): Promise<void>;
  /** The turns, tokens and cost of the whole session. A turn still running counts as a turn and has used nothing yet. */
  usage(sessionId: string): Promise<SessionUsage>;

  /** `usage` of each of these sessions, in one read: a session with no turn is absent. */
  usageOfSessions(sessionIds: readonly string[]): Promise<ReadonlyMap<string, SessionUsage>>;

  get(turnId: string): Promise<SessionTurn | null>;

  /** The turn the client named with `externalRef`, in its tenant: null when it named none. */
  byExternalRef(tenant: string, externalRef: string): Promise<SessionTurn | null>;

  add(turn: SessionTurn): Promise<void>;

  /**
   * Keep the changes made to a turn this repository returned, **except the columns that other writers own**: `state` (only
   * `move`, `claim`, `resolve` and the cancels write it), `cancelRequestedAt` and `cancelReason` (`markCancel`). A stale copy
   * saved late therefore cannot undo a close, a cancel mark or a resolve that committed meanwhile.
   */
  save(turn: SessionTurn): Promise<void>;

  /**
   * Move the turn by `event` (`turnStep`), writing the turn's other columns with it, as ONE conditional `UPDATE ... WHERE state IN
   * (turnSources(event))`: `true` when it won (the loaded turn shows the new state), `false` when the turn was not where the
   * event needs it (another writer closed, cancelled or resolved it first): nothing was written, and the caller reloads. A
   * terminal turn is never moved. `guard.lastEventAt`, when given, adds "and its last sign of life is still this" to the `WHERE`: a sweeper that read a turn as stale does not close one that beat since. A turn moved to a terminal state other than `final_answer` with no cause is given one
   * (`turn_cause.fillMissingCause`), never refused.
   */
  move(turn: SessionTurn, event: TurnEvent, guard?: { readonly lastEventAt?: Date | null }): Promise<boolean>;

  /**
   * Show that the turn is alive: only `lastEventAt`, and only while a process holds it (`HELD_TURN_STATES`). `false` when it
   * is not held any more. The heartbeat's write: it never touches the state or a cancel mark.
   */
  touch(turnId: string, at: Date): Promise<boolean>;

  /**
   * The state the database holds now, read fresh: not what a loaded turn remembers. A heartbeat asks it, to learn that a
   * sweeper closed the turn.
   */
  stateOf(turnId: string): Promise<SessionTurnState | null>;

  /** Who holds the turn now (`claimedBy`), read fresh: a run learns the turn was reclaimed from it before it writes the turn's end. */
  holderOf(turnId: string): Promise<string | null>;


  /**
   * Move a `pending` turn to `running`, once: the one update that wins says so (`true`), and any other worker, at the
   * same moment or later, finds it taken (`false`). The loaded turn, if there is one, shows the claim.
   */
  claim(turnId: string, worker: string, at: Date): Promise<boolean>;

  /**
   * Claim the `pending` turn of an open session (`active` or `idle`) that has waited longest (`lastEventAt`: when it was
   * queued, or handed what it waited for), as `claim` does. A turn another worker is claiming at that moment is skipped,
   * not waited for, so workers that ask together each get a different turn. `metadata` keeps to the turns whose metadata
   * holds every one of its pairs: a worker that runs one kind of turn leaves the others alone. null when nothing is
   * pending.
   */
  claimNext(
    worker: string,
    at: Date,
    options?: { readonly metadata?: Readonly<Record<string, string>> | null },
  ): Promise<SessionTurn | null>;

  /** The turn of the session that has not ended (`pending`, `running` or waiting): there is at most one. */
  current(sessionId: string): Promise<SessionTurn | null>;

  /**
   * Hand what arrived to a turn that waits for a person, once and atomically: it becomes `pending` with the resolutions
   * stored, for a worker to claim and resume. `false` when it was not waiting (another answer, a cancel, or an expiry got
   * there first).
   */
  resolve(turnId: string, resolutions: readonly Record<string, unknown>[], at: Date): Promise<boolean>;

  /**
   * Close a turn that waits for a person as `canceled`, once and atomically: `false` when it was resolved or closed
   * first. `cause`: the cause columns written with it (`turn_cause.causeColumns`).
   */
  cancelWaiting(
    turnId: string,
    at: Date,
    reason: string,
    options?: { readonly cause?: Readonly<Record<string, unknown>> | null },
  ): Promise<boolean>;

  /**
   * Turns waiting for a person whose first deadline is `now` or earlier, oldest first, each locked until the unit of work
   * ends: a turn another unit holds (an answer arriving as it expires) is skipped.
   */
  awaitingDue(now: Date, options: { readonly limit: number }): Promise<readonly SessionTurn[]>;

  /**
   * Close a `pending` turn as `canceled`, once and atomically: `false` when a worker claimed it first. `cause`: the cause
   * columns written with it.
   */
  cancelPending(
    turnId: string,
    at: Date,
    reason: string,
    options?: { readonly cause?: Readonly<Record<string, unknown>> | null },
  ): Promise<boolean>;

  /**
   * Note that a cancel was asked for on a turn that is not pending and has not ended, once: `false` when it already was,
   * or the turn has ended. The turn's own process finds the mark at its next check and stops.
   */
  markCancel(turnId: string, at: Date, reason: string): Promise<boolean>;

  /** What the database says of a turn now, read fresh: its state, and the cancel that was asked for, if any. */
  liveness(turnId: string): Promise<TurnLiveness | null>;

  /** Read a loaded turn again from the database, so it shows what another unit wrote. */
  reload(turn: SessionTurn): Promise<void>;

  /**
   * The turns still `running` whose last sign of life (`lastEventAt`, or `startedAt` when it never beat) is older than
   * `before`, oldest first, locked so that two sweepers do not take the same one.
   */
  stale(before: Date, options: { readonly limit: number }): Promise<readonly SessionTurn[]>;

  /** The turns that have not ended (pending, running, waiting), counted by state, over the sessions `where` selects. */
  activeByState(where: UsageFilter): Promise<ReadonlyMap<SessionTurnState, number>>;

  /**
   * Turns, tokens and cost of the turns that started in `[startedFrom, startedTo)`, over the sessions `where` selects,
   * grouped: largest cost first. A turn that has not started (pending) is in no window.
   */
  usageReport(
    where: UsageFilter,
    options: {
      readonly group: UsageGroup;
      readonly labelKey?: string | null;
      readonly startedFrom?: Date | null;
      readonly startedTo?: Date | null;
    },
  ): Promise<readonly UsageRow[]>;

  /**
   * The turns waiting on something outside (`WAITING_TURN_STATES`: `awaiting_approval`, `awaiting_input`, `awaiting_tool`) in the sessions `where` selects, oldest first (by when
   * they began to wait, then id): `limit` of them after the first `offset`.
   */
  waiting(where: UsageFilter, options: { readonly limit: number; readonly offset: number }): Promise<readonly SessionTurn[]>;

  /** Whether a turn of the session is running or waiting: not yet terminal. */
  inFlight(sessionId: string): Promise<boolean>;

  /** The turns a timeline holds, in order, up to and including `throughDepth` when given. */
  /** `onTimeline` of each of these timelines, in two reads for all of them: a timeline with no turn is absent. */
  onTimelines(timelineIds: readonly string[]): Promise<ReadonlyMap<string, readonly SessionTurn[]>>;

  onTimeline(timelineId: string, options?: { readonly throughDepth?: number | null }): Promise<readonly SessionTurn[]>;

  /**
   * One page of `onTimeline`: up to `limit` turns deeper than `afterDepth`, in order, and whether more follow. Two reads however long the
   * timeline is, so a transcript page costs by its size and not by the session's.
   */
  onTimelinePage(timelineId: string, options: { readonly afterDepth: number; readonly limit: number }): Promise<{ readonly turns: readonly SessionTurn[]; readonly more: boolean }>;

  /** The last `limit` turns of `onTimeline` (oldest first): what a reader of the latest state needs from a long timeline. */
  tailOfTimeline(timelineId: string, limit: number): Promise<readonly SessionTurn[]>;
}
