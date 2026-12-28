
import { EventType } from "@agent-harness/event-bus";
import type { SessionSummaryStoredData } from "@agent-harness/event-bus";
import { newSessionTurnSummary, turnSummaryChanges } from "@agent-harness/sessions";
import type { SessionSummary, SessionTurnSummary, TurnSummaryWrite, ISessionUnitOfWork } from "@agent-harness/sessions";
import { SessionSummaryEntity, SessionTurnSummaryEntity } from "../Entities";
import type { MikroUnit } from "../Unit";
import { dropOwners } from "./Embeddings";
import { emitEvent } from "./Emit";
import { run, select } from "./Support";

const CHUNK = 400;

const withDefaults = (row: SessionSummary): SessionSummary => ({
  ...row,
  coveredTurnIds: row.coveredTurnIds ?? [],
  kept: row.kept ?? { messages: 0 },
  skills: row.skills ?? [],
});

const turnRow = (row: SessionTurnSummary): SessionTurnSummary => ({ ...row, memoryIds: row.memoryIds ?? [] });

type ISessionSummaryRepository = ISessionUnitOfWork["summaries"];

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

  async coveringTurnsOfSession(sessionId: string, turnIds: readonly string[]): Promise<readonly SessionSummary[]> {
    const inside = new Set(turnIds);
    const found = await this.unit.rows<SessionSummary>(SessionSummaryEntity, { sessionId }, { orderBy: [{ createdAt: "desc" }, { revision: "desc" }, { id: "desc" }] });
    return found.map(withDefaults).filter((one) => one.coveredTurnIds.length > 0 && one.coveredTurnIds.every((id) => inside.has(id)));
  }

  async putTurnSummary(write: TurnSummaryWrite): Promise<{ readonly row: SessionTurnSummary; readonly summaryStored: boolean }> {
    const { turnId, timelineId, sessionId, tenant } = write;
    const fresh = newSessionTurnSummary({ turnId, timelineId, sessionId, tenant, content: "", producedBy: "" });
    // Insert first, then lock and read: two writers of one turn (the after-turn job and compaction) meet on one row.
    await run(
      this.unit,
      `insert into session_turn_summaries (id, turn_id, timeline_id, session_id, tenant, content, token_count, replaced_token_count, produced_by, created_at)
       values (?, ?, ?, ?, ?, '', 0, 0, '', ?) on conflict (turn_id) do nothing`,
      [write.id ?? fresh.id, turnId, timelineId, sessionId, tenant, this.unit.now().getTime()],
    );
    const held = turnRow((await this.unit.one<SessionTurnSummary>(SessionTurnSummaryEntity, { turnId }, "update"))!);
    const changes = turnSummaryChanges(held, write, await this.sequencesOf(turnId, held, write));
    if (Object.keys(changes).length > 0) {
      await this.unit.update(SessionTurnSummaryEntity, { id: held.id }, changes);
    }
    const summaryStored = changes.content !== undefined;
    if (summaryStored && held.content !== "") {
      // The vectors and the job belong to the replaced text.
      await dropOwners(this.unit, "turn_summary", [held.id]);
    }
    return { row: { ...held, ...changes }, summaryStored };
  }

  private async sequencesOf(turnId: string, held: SessionTurnSummary, write: TurnSummaryWrite): Promise<(messageId: string) => number | undefined> {
    const through = write.extraction?.through;
    const ids = [
      held.throughMessageId,
      held.extracted?.kind === "message" ? held.extracted.messageId : null,
      write.summary?.throughMessageId,
      through?.kind === "message" ? through.messageId : null,
    ].filter((id): id is string => typeof id === "string");
    if (ids.length === 0) return () => undefined;
    const rows = await select<{ id: string; sequence: number | string }>(
      this.unit,
      `select id, sequence from session_messages where turn_id = ? and id in (${ids.map(() => "?").join(", ")})`,
      [turnId, ...ids],
    );
    const found = new Map(rows.map((row) => [row.id, Number(row.sequence)]));
    return (messageId) => found.get(messageId);
  }

  async turnSummariesFor(turnIds: readonly string[]): Promise<readonly SessionTurnSummary[]> {
    const ids = [...new Set(turnIds)];
    const found: SessionTurnSummary[] = [];
    for (let start = 0; start < ids.length; start += CHUNK) {
      found.push(...(await this.unit.rows<SessionTurnSummary>(SessionTurnSummaryEntity, { turnId: { $in: ids.slice(start, start + CHUNK) } })));
    }
    return found.map(turnRow);
  }

  async turnSummariesOf(sessionId: string): Promise<readonly SessionTurnSummary[]> {
    const found = await this.unit.rows<SessionTurnSummary>(SessionTurnSummaryEntity, { sessionId }, { orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
    return found.map(turnRow);
  }

  async removeTurnSummaries(turnId: string): Promise<number> {
    const found = await this.unit.rows<{ id: string }>(SessionTurnSummaryEntity, { turnId });
    await dropOwners(this.unit, "turn_summary", found.map((summary) => summary.id));
    return await this.unit.delete(SessionTurnSummaryEntity, { turnId });
  }
}
