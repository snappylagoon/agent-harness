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
    // one statement however long the prefix is (a branch of a long session must not cost a statement per turn)
    return await this.unit.use(async (em) => {
      const result = (await em.execute(
        "insert into session_timeline_turns (timeline_id, turn_id, depth) select ?, turn_id, depth from session_timeline_turns where timeline_id = ? and depth <= ?",
        [targetId, sourceId, options.throughDepth] as never,
        "run",
      )) as { affectedRows?: number; rowCount?: number } | undefined;
      return Number(result?.affectedRows ?? result?.rowCount ?? 0);
    });
  }
}
