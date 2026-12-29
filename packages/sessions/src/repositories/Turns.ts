import type { Visibility } from "../Access";
import type { SessionTurn, SessionTurnState, TurnEvent } from "../records";

export type SessionUsage = {
  readonly turns: number;
  readonly tokens: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly costUsd: string;
  readonly unpricedTurns: number;
};

export function sessionUsage(init: Partial<SessionUsage> = {}): SessionUsage {
  return { turns: 0, tokens: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: "0", unpricedTurns: 0, ...init };
}

export const UsageGroup = {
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
  readonly key: string | null;
  readonly sessions: number;
  readonly turns: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costUsd: string;
  readonly unpricedTurns: number;
};

export type TurnLiveness = {
  readonly state: SessionTurnState;
  readonly cancelReason: string | null;
};

export type WorkingTurn = { readonly turnId: string; readonly sessionId: string };

export interface ISessionTurnRepository {
  /** The open turns of all sessions that do not wait for a person: pending, running or awaiting a tool. */
  working(): Promise<readonly WorkingTurn[]>;

  updateActivity(turn: SessionTurn, snapshot: SessionTurn["snapshot"]): Promise<boolean>;

  personAsked(turn: SessionTurn, kind: "question" | "approval", askId: string): Promise<void>;
  usage(sessionId: string): Promise<SessionUsage>;

  usageOfSessions(sessionIds: readonly string[]): Promise<ReadonlyMap<string, SessionUsage>>;

  get(turnId: string): Promise<SessionTurn | null>;

  byExternalRef(tenant: string, externalRef: string): Promise<SessionTurn | null>;

  add(turn: SessionTurn): Promise<void>;

  save(turn: SessionTurn): Promise<void>;

  /** Locks the turn's row for the unit (where the database locks rows) and gives its stored state. null: no such turn. */
  lockForUsage(turnId: string): Promise<SessionTurnState | null>;

  /** Writes only the total of a turn and how many of its calls have no price, and announces it on the bus. */
  settleUsage(turnId: string, cost: { readonly costUsd: string | null; readonly unpricedMessages: number }): Promise<void>;

  move(turn: SessionTurn, event: TurnEvent, guard?: { readonly lastEventAt?: Date | null }): Promise<boolean>;

  touch(turnId: string, at: Date): Promise<boolean>;

  stateOf(turnId: string): Promise<SessionTurnState | null>;

  holderOf(turnId: string): Promise<string | null>;


  claim(turnId: string, worker: string, at: Date): Promise<boolean>;

  anyPending(): Promise<boolean>;

  claimNext(
    worker: string,
    at: Date,
    options?: { readonly metadata?: Readonly<Record<string, string>> | null; readonly skipMetadataKeys?: readonly string[] },
  ): Promise<SessionTurn | null>;

  current(sessionId: string): Promise<SessionTurn | null>;

  resolve(turnId: string, resolutions: readonly Record<string, unknown>[], at: Date): Promise<boolean>;

  cancelWaiting(
    turnId: string,
    at: Date,
    reason: string,
    options?: { readonly cause?: Readonly<Record<string, unknown>> | null },
  ): Promise<boolean>;

  awaitingDue(now: Date, options: { readonly limit: number }): Promise<readonly SessionTurn[]>;

  cancelPending(
    turnId: string,
    at: Date,
    reason: string,
    options?: { readonly cause?: Readonly<Record<string, unknown>> | null },
  ): Promise<boolean>;

  markCancel(turnId: string, at: Date, reason: string): Promise<boolean>;

  liveness(turnId: string): Promise<TurnLiveness | null>;

  reload(turn: SessionTurn): Promise<void>;

  stale(before: Date, options: { readonly limit: number }): Promise<readonly SessionTurn[]>;

  activeByState(where: UsageFilter): Promise<ReadonlyMap<SessionTurnState, number>>;

  usageReport(
    where: UsageFilter,
    options: {
      readonly group: UsageGroup;
      readonly labelKey?: string | null;
      readonly startedFrom?: Date | null;
      readonly startedTo?: Date | null;
    },
  ): Promise<readonly UsageRow[]>;

  waiting(where: UsageFilter, options: { readonly limit: number; readonly offset: number }): Promise<readonly SessionTurn[]>;

  inFlight(sessionId: string): Promise<boolean>;

  onTimelines(timelineIds: readonly string[]): Promise<ReadonlyMap<string, readonly SessionTurn[]>>;

  onTimeline(timelineId: string, options?: { readonly throughDepth?: number | null }): Promise<readonly SessionTurn[]>;

  onTimelinePage(timelineId: string, options: { readonly afterDepth: number; readonly limit: number }): Promise<{ readonly turns: readonly SessionTurn[]; readonly more: boolean }>;

  /** The newest `limit` turns whose depth is below `beforeDepth` (all of them when null), oldest first; `more` says an older turn is left. */
  onTimelineBefore(timelineId: string, options: { readonly beforeDepth: number | null; readonly limit: number }): Promise<{ readonly turns: readonly SessionTurn[]; readonly more: boolean }>;

  tailOfTimeline(timelineId: string, limit: number): Promise<readonly SessionTurn[]>;
}
