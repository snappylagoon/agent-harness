import type { SessionSummary, SessionTurnSummary, TurnSummaryWrite } from "../records";

export interface ISessionSummaryRepository {
  add(summary: SessionSummary): Promise<void>;

  latest(sessionId: string, timelineId: string): Promise<SessionSummary | null>;

  revisions(sessionId: string, timelineId: string): Promise<readonly SessionSummary[]>;

  /** The checkpoints of the timeline whose covered turns all lie in `turnIds`, newest revision first. */
  coveringTurns(sessionId: string, timelineId: string, turnIds: readonly string[]): Promise<readonly SessionSummary[]>;

  /** The blocks of any timeline of the session whose covered turns all lie in `turnIds`, newest first. */
  coveringTurnsOfSession(sessionId: string, turnIds: readonly string[]): Promise<readonly SessionSummary[]>;

  /** Makes or moves forward the row of a turn. `summaryStored` is true when the summary text changed. */
  putTurnSummary(write: TurnSummaryWrite): Promise<{ readonly row: SessionTurnSummary; readonly summaryStored: boolean }>;

  /** The rows of these turns (at most one each), in one read. A row may have empty `content`. */
  turnSummariesFor(turnIds: readonly string[]): Promise<readonly SessionTurnSummary[]>;

  turnSummariesOf(sessionId: string): Promise<readonly SessionTurnSummary[]>;

  removeTurnSummaries(turnId: string): Promise<number>;
}
