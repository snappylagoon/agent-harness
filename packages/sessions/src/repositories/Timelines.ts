import type { SessionTimeline, SessionTimelineTurn, SessionTurn } from "../records";

export interface ISessionTimelineRepository {
  get(timelineId: string): Promise<SessionTimeline | null>;

  ofSession(sessionId: string): Promise<readonly SessionTimeline[]>;

  add(timeline: SessionTimeline): Promise<void>;

  append(membership: SessionTimelineTurn): Promise<void>;

  head(timelineId: string): Promise<SessionTurn | null>;

  turnCount(timelineId: string): Promise<number>;

  copyMembership(sourceId: string, targetId: string, options: { readonly throughDepth: number }): Promise<number>;
}
