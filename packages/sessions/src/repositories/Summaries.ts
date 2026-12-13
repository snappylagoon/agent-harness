import type { SessionSummary, SessionTurnSummary } from "../records";

/** `ISessionSummaryRepository`: the rolling summaries of a session, written about the record and never its source. */
export interface ISessionSummaryRepository {
  add(summary: SessionSummary): Promise<void>;

  /** The newest revision written on this timeline. */
  latest(sessionId: string, timelineId: string): Promise<SessionSummary | null>;

  /** Every revision written on this timeline, newest first. */
  revisions(sessionId: string, timelineId: string): Promise<readonly SessionSummary[]>;

  /** Write a turn's summary on a timeline. One per turn and timeline: a second is an error. */
  addTurnSummary(summary: SessionTurnSummary): Promise<void>;

  /** The turn's summary on this timeline, or null. */
  turnSummary(turnId: string, timelineId: string): Promise<SessionTurnSummary | null>;

  /**
   * The summaries of a session's turns, oldest first, on one timeline (every timeline when null). Filtered by the
   * session's own columns: no join.
   */
  turnSummariesOf(sessionId: string, timelineId?: string | null): Promise<readonly SessionTurnSummary[]>;

  /** Remove the turn's summaries, with their vectors and jobs. How many summaries. */
  removeTurnSummaries(turnId: string): Promise<number>;
}
