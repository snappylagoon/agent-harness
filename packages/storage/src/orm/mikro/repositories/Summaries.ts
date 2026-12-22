
import { EventType } from "@agent-harness/event-bus";
import type { SessionSummaryStoredData } from "@agent-harness/event-bus";
import type { SessionSummary, SessionTurnSummary } from "@agent-harness/sessions";
import type { ISessionSummaryRepository } from "@agent-harness/sessions/repositories/Summaries";
import { SessionSummaryEntity, SessionTurnSummaryEntity } from "../Entities";
import type { MikroUnit } from "../Unit";
import { dropOwners } from "./Embeddings";
import { emitEvent } from "./Emit";

const withDefaults = (row: SessionSummary): SessionSummary => ({
  ...row,
  coveredTurnIds: row.coveredTurnIds ?? [],
  kept: row.kept ?? { messages: 0 },
  skills: row.skills ?? [],
});

export class MikroSessionSummaryRepository implements ISessionSummaryRepository {
  constructor(private readonly unit: MikroUnit) {}

  async add(summary: SessionSummary): Promise<void> {
    summary.createdAt ??= this.unit.now();
    await this.unit.insert(SessionSummaryEntity, summary);
    await emitEvent(this.unit, EventType.SessionSummaryStored, summary.sessionId, {
      session_id: summary.sessionId, timeline_id: summary.timelineId, summary_id: summary.id, revision: summary.revision,
    } satisfies SessionSummaryStoredData);
  }

  async revisions(sessionId: string, timelineId: string): Promise<readonly SessionSummary[]> {
    const found = await this.unit.rows<SessionSummary>(SessionSummaryEntity, { sessionId, timelineId }, { orderBy: { revision: "desc" } });
    return found.map(withDefaults);
  }

  async coveringTurns(sessionId: string, timelineId: string, turnIds: readonly string[]): Promise<readonly SessionSummary[]> {
    const inside = new Set(turnIds);
    return (await this.revisions(sessionId, timelineId)).filter(
      (one) => one.coveredTurnIds.length > 0 && one.coveredTurnIds.every((id) => inside.has(id)),
    );
  }

  async latest(sessionId: string, timelineId: string): Promise<SessionSummary | null> {
    const newest = await this.unit.rows<SessionSummary>(SessionSummaryEntity, { sessionId, timelineId }, { orderBy: { revision: "desc" }, limit: 1 });
    return newest[0] === undefined ? null : withDefaults(newest[0]);
  }

  async addTurnSummary(summary: SessionTurnSummary): Promise<void> {
    summary.createdAt ??= this.unit.now();
    await this.unit.insert(SessionTurnSummaryEntity, summary);
  }

  async turnSummary(turnId: string, timelineId: string): Promise<SessionTurnSummary | null> {
    return await this.unit.one<SessionTurnSummary>(SessionTurnSummaryEntity, { turnId, timelineId });
  }

  async turnSummariesOf(sessionId: string, timelineId: string | null = null): Promise<readonly SessionTurnSummary[]> {
    return await this.unit.rows<SessionTurnSummary>(
      SessionTurnSummaryEntity,
      timelineId === null ? { sessionId } : { sessionId, timelineId },
      { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
    );
  }

  async removeTurnSummaries(turnId: string): Promise<number> {
    const found = await this.unit.rows<{ id: string }>(SessionTurnSummaryEntity, { turnId });
    await dropOwners(this.unit, "turn_summary", found.map((summary) => summary.id));
    return await this.unit.delete(SessionTurnSummaryEntity, { turnId });
  }
}
