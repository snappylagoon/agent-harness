/** `MikroSessionTimelineRepository`: `ISessionTimelineRepository` over MikroORM (all seven methods). */

import type { SessionTimeline, SessionTimelineTurn, SessionTurn } from "@agent-harness/sessions";
import type { ISessionTimelineRepository } from "@agent-harness/sessions/repositories/Timelines";
import { SessionTimelineEntity, SessionTimelineTurnEntity, SessionTurnEntity } from "../Entities";
import type { MikroUnit } from "../Unit";

export class MikroSessionTimelineRepository implements ISessionTimelineRepository {
  constructor(private readonly unit: MikroUnit) {}

  async get(timelineId: string): Promise<SessionTimeline | null> {
    return await this.unit.one<SessionTimeline>(SessionTimelineEntity, { id: timelineId });
  }

  async ofSession(sessionId: string): Promise<readonly SessionTimeline[]> {
    return await this.unit.rows<SessionTimeline>(SessionTimelineEntity, { sessionId }, { orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  }

  async add(timeline: SessionTimeline): Promise<void> {
    timeline.createdAt ??= this.unit.now();
    await this.unit.insert(SessionTimelineEntity, timeline);
  }

  async append(membership: SessionTimelineTurn): Promise<void> {
    await this.unit.insert(SessionTimelineTurnEntity, membership);
  }

  async head(timelineId: string): Promise<SessionTurn | null> {
    const latest = await this.unit.rows<SessionTimelineTurn>(SessionTimelineTurnEntity, { timelineId }, { orderBy: { depth: "desc" }, limit: 1 });
    const turnId = latest[0]?.turnId;
    return turnId === undefined ? null : await this.unit.one<SessionTurn>(SessionTurnEntity, { id: turnId });
  }

  async turnCount(timelineId: string): Promise<number> {
    return await this.unit.count(SessionTimelineTurnEntity, { timelineId });
  }

  async copyMembership(sourceId: string, targetId: string, options: { readonly throughDepth: number }): Promise<number> {
    const held = await this.unit.rows<SessionTimelineTurn>(
      SessionTimelineTurnEntity,
      { timelineId: sourceId, depth: { $lte: options.throughDepth } },
      { orderBy: { depth: "asc" } },
    );
    for (const row of held) {
      await this.unit.insert(SessionTimelineTurnEntity, { timelineId: targetId, turnId: row.turnId, depth: row.depth });
    }
    return held.length;
  }
}
