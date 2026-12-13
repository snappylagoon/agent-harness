import type { SessionTimeline, SessionTimelineTurn, SessionTurn } from "../records";

/** `ISessionTimelineRepository`: the branches of a session, and which turns each holds. */
export interface ISessionTimelineRepository {
  get(timelineId: string): Promise<SessionTimeline | null>;

  /** Every branch of the session, oldest first. */
  ofSession(sessionId: string): Promise<readonly SessionTimeline[]>;

  add(timeline: SessionTimeline): Promise<void>;

  /** Put a turn at the end of a timeline. */
  append(membership: SessionTimelineTurn): Promise<void>;

  /** The last turn of the timeline, or null while it is empty. */
  head(timelineId: string): Promise<SessionTurn | null>;

  turnCount(timelineId: string): Promise<number>;

  /**
   * Give `targetId` the turns of `sourceId` up to and including `throughDepth`, in the same order: a branch copies
   * membership, never turns. Returns how many.
   */
  copyMembership(sourceId: string, targetId: string, options: { readonly throughDepth: number }): Promise<number>;
}
