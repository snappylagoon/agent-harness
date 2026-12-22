import type { SessionSummary, SessionTurnSummary } from "../records";

export interface ISessionSummaryRepository {
  add(summary: SessionSummary): Promise<void>;

  latest(sessionId: string, timelineId: string): Promise<SessionSummary | null>;

  revisions(sessionId: string, timelineId: string): Promise<readonly SessionSummary[]>;

  /** The checkpoints of the timeline whose covered turns all lie in `turnIds`, newest revision first. */
  coveringTurns(sessionId: string, timelineId: string, turnIds: readonly string[]): Promise<readonly SessionSummary[]>;

  addTurnSummary(summary: SessionTurnSummary): Promise<void>;

  turnSummary(turnId: string, timelineId: string): Promise<SessionTurnSummary | null>;

  turnSummariesOf(sessionId: string, timelineId?: string | null): Promise<readonly SessionTurnSummary[]>;

  removeTurnSummaries(turnId: string): Promise<number>;
}
