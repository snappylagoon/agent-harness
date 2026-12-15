import { EventType } from "@agent-harness/event-bus";
import type { BrowserAutomationRecord, IBrowserAutomationRepository } from "@agent-harness/sessions";
import { BrowserAutomationRecordEntity } from "../EntitiesAutomation";
import type { MikroUnit } from "../Unit";
import { emitEvent } from "./Emit";
import { BrowserActionOutcome } from "@agent-harness/core";

const row = (record: BrowserAutomationRecord) => ({ id: record.id, tenant: record.tenant, sessionId: record.sessionId, callerId: record.callerId, requestId: record.requestId, revision: record.revision, phase: record.state.phase, kind: record.kind, sha256: record.kind === "capture" ? record.candidate.sha256 : null, nativeRelease: record.kind === "capture" ? record.nativeRelease : null, record });
export class MikroBrowserAutomation implements IBrowserAutomationRepository {
  constructor(private readonly unit: MikroUnit) {}
  async get(id: string): Promise<BrowserAutomationRecord | null> { return (await this.unit.one<{ record: BrowserAutomationRecord }>(BrowserAutomationRecordEntity, { id }))?.record ?? null; }
  async byRequest(kind: BrowserAutomationRecord["kind"], tenant: string, sessionId: string, callerId: string, requestId: string): Promise<BrowserAutomationRecord | null> { return (await this.unit.one<{ record: BrowserAutomationRecord }>(BrowserAutomationRecordEntity, { kind, tenant, sessionId, callerId, requestId }))?.record ?? null; }
  async list(kind: BrowserAutomationRecord["kind"], sessionId: string, limit: number): Promise<BrowserAutomationRecord[]> { return (await this.unit.rows<{ record: BrowserAutomationRecord }>(BrowserAutomationRecordEntity, { kind, sessionId }, { orderBy: { id: "asc" }, limit })).map(result => result.record); }
  async pendingCaptures(tenant: string, limit: number) { return (await this.unit.rows<{ record: Extract<BrowserAutomationRecord, { kind: "capture" }> }>(BrowserAutomationRecordEntity, { tenant, kind: "capture", nativeRelease: "released", phase: { $in: ["staged", "stored", "cleanup_pending"] } }, { orderBy: { id: "asc" }, limit })).map(result => result.record); }
  async pendingActions(tenant: string, limit: number) { return (await this.unit.rows<{ record: Extract<BrowserAutomationRecord, { kind: "action" }> }>(BrowserAutomationRecordEntity, { tenant, kind: "action", phase: { $ne: "terminal" } }, { orderBy: { id: "asc" }, limit })).map(result => result.record); }
  async add(record: BrowserAutomationRecord): Promise<BrowserAutomationRecord> {
    const inserted = await this.unit.use(em => em.createQueryBuilder(BrowserAutomationRecordEntity).insert(row(record) as never).onConflict().ignore().execute("run"));
    const stored = await this.byRequest(record.kind, record.tenant, record.sessionId, record.callerId, record.requestId);
    if (!stored) throw new Error("browser record insert has no durable identity");
    if (inserted.affectedRows === 1) await this.changed(record);
    return stored;
  }
  async replace(record: BrowserAutomationRecord, expectedRevision: number): Promise<boolean> {
    const before = record.kind === "page" ? await this.get(record.id) : null;
    if (!(await this.unit.race(BrowserAutomationRecordEntity, { id: record.id, tenant: record.tenant, kind: record.kind, revision: expectedRevision }, row(record)))) return false;
    await this.changed(record); await this.handoff(before, record); return true;
  }
  async deleteForSession(sessionId: string): Promise<void> { await this.unit.delete(BrowserAutomationRecordEntity, { sessionId }); }
  /** Login handoff facts: a page entering or leaving awaiting_person (a cancelled or closed page is not a resume). */
  private async handoff(before: BrowserAutomationRecord | null, record: BrowserAutomationRecord): Promise<void> {
    if (record.kind !== "page" || before?.kind !== "page") return;
    const waiting = record.state.phase === "awaiting_person" ? record.state : null, was = before.state.phase === "awaiting_person" ? before.state : null;
    if (waiting && !was) await emitEvent(this.unit, EventType.BrowserLoginWallDetected, record.id, { session_id: record.sessionId, page_id: record.id, origin: waiting.origin, epoch: record.revision });
    else if (was && !waiting && record.state.phase !== "closed") await emitEvent(this.unit, EventType.BrowserPersonResumed, record.id, { session_id: record.sessionId, page_id: record.id, origin: was.origin, epoch: record.revision });
  }
  private async changed(record: BrowserAutomationRecord): Promise<void> {
    if (!record.sessionId) throw new Error("browser record requires a session");
    if (record.kind !== "action" && record.kind !== "grant") return;
    const outcome = record.kind === "action" && record.state.phase === "terminal" ? record.state.receipt.kind === "refused" ? BrowserActionOutcome.Refused : record.state.receipt.kind === "uncertain" ? BrowserActionOutcome.Uncertain : BrowserActionOutcome.Completed : undefined;
    await emitEvent(this.unit, record.kind === "action" ? EventType.BrowserActionChanged : EventType.BrowserGrantChanged, record.id, { session_id: record.sessionId, ...(record.kind === "action" ? { action_id: record.id } : { grant_id: record.id }), revision: record.revision, state: record.state.phase, ...(outcome === undefined ? {} : { outcome }) });
  }
}
