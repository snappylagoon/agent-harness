import { EventType } from "@agent-harness/event-bus";
import type { ComputerAutomationRecord, IComputerAutomationRepository } from "@agent-harness/sessions";
import { ComputerActionOutcome, ComputerReceiptKind } from "@agent-harness/core";
import { ComputerAutomationRecordEntity } from "../EntitiesAutomation";
import type { MikroUnit } from "../Unit";
import { emitEvent } from "./Emit";

type Of<K extends ComputerAutomationRecord["kind"]> = Extract<ComputerAutomationRecord, { kind: K }>;
const row = (record: ComputerAutomationRecord) => ({ id: record.id, tenant: record.tenant, sessionId: record.sessionId, callerId: record.callerId, requestId: record.requestId, revision: record.revision, phase: record.state.phase, kind: record.kind, sha256: record.kind === "capture" ? record.candidate.sha256 : null, nativeRelease: record.kind === "capture" ? record.nativeRelease : null, record });
export class MikroComputerAutomation implements IComputerAutomationRepository {
  constructor(private readonly unit: MikroUnit) {}
  async get(id: string): Promise<ComputerAutomationRecord | null> { return (await this.unit.one<{ record: ComputerAutomationRecord }>(ComputerAutomationRecordEntity, { id }))?.record ?? null; }
  async byRequest(kind: ComputerAutomationRecord["kind"], tenant: string, sessionId: string, callerId: string, requestId: string): Promise<ComputerAutomationRecord | null> { return (await this.unit.one<{ record: ComputerAutomationRecord }>(ComputerAutomationRecordEntity, { kind, tenant, sessionId, callerId, requestId }))?.record ?? null; }
  async list(kind: ComputerAutomationRecord["kind"], sessionId: string, limit: number): Promise<ComputerAutomationRecord[]> { return (await this.unit.rows<{ record: ComputerAutomationRecord }>(ComputerAutomationRecordEntity, { kind, sessionId }, { orderBy: { id: "asc" }, limit })).map(result => result.record); }
  async approvedGrants(tenant: string, limit: number) { return (await this.unit.rows<{ record: Of<"grant"> }>(ComputerAutomationRecordEntity, { tenant, kind: "grant", phase: "approved" }, { orderBy: { id: "asc" }, limit })).map(result => result.record); }
  async pendingCaptures(tenant: string, limit: number) { return (await this.unit.rows<{ record: Of<"capture"> }>(ComputerAutomationRecordEntity, { tenant, kind: "capture", nativeRelease: "released", phase: { $in: ["staged", "stored", "cleanup_pending"] } }, { orderBy: { id: "asc" }, limit })).map(result => result.record); }
  async pendingActions(tenant: string, limit: number) { return (await this.unit.rows<{ record: Of<"action"> }>(ComputerAutomationRecordEntity, { tenant, kind: "action", phase: { $ne: "terminal" } }, { orderBy: { id: "asc" }, limit })).map(result => result.record); }
  async add(record: ComputerAutomationRecord): Promise<ComputerAutomationRecord> {
    const inserted = await this.unit.use(em => em.createQueryBuilder(ComputerAutomationRecordEntity).insert(row(record) as never).onConflict().ignore().execute("run"));
    const stored = await this.byRequest(record.kind, record.tenant, record.sessionId, record.callerId, record.requestId);
    if (!stored) throw new Error("computer record insert has no durable identity");
    if (inserted.affectedRows === 1) await this.changed(record);
    return stored;
  }
  async replace(record: ComputerAutomationRecord, expectedRevision: number): Promise<boolean> {
    const before = record.kind === "target" ? await this.get(record.id) : null;
    if (!(await this.unit.race(ComputerAutomationRecordEntity, { id: record.id, tenant: record.tenant, kind: record.kind, revision: expectedRevision }, row(record)))) return false;
    await this.changed(record); await this.handoff(before, record); return true;
  }
  async deleteForSession(sessionId: string): Promise<void> { await this.unit.delete(ComputerAutomationRecordEntity, { sessionId }); }
  /** Takeover facts: a target entering awaiting_person (user takeover or elevated window), or leaving it for ready. A cancelled or closed target is not a resume. */
  private async handoff(before: ComputerAutomationRecord | null, record: ComputerAutomationRecord): Promise<void> {
    if (record.kind !== "target" || before?.kind !== "target") return;
    const waiting = record.state.phase === "awaiting_person" ? record.state : null, was = before.state.phase === "awaiting_person" ? before.state : null;
    if (waiting && !was) await emitEvent(this.unit, EventType.ComputerTakeoverDetected, record.id, { session_id: record.sessionId, target_id: record.id, reason: waiting.reason, epoch: record.revision });
    else if (was && !waiting && record.state.phase === "ready") await emitEvent(this.unit, EventType.ComputerPersonResumed, record.id, { session_id: record.sessionId, target_id: record.id, reason: was.reason, epoch: record.revision });
  }
  private async changed(record: ComputerAutomationRecord): Promise<void> {
    if (!record.sessionId) throw new Error("computer record requires a session");
    if (record.kind !== "action" && record.kind !== "grant") return;
    const outcome = record.kind === "action" && record.state.phase === "terminal" ? record.state.receipt.kind === ComputerReceiptKind.Refused ? ComputerActionOutcome.Refused : record.state.receipt.kind === ComputerReceiptKind.Uncertain ? ComputerActionOutcome.Uncertain : ComputerActionOutcome.Completed : undefined;
    await emitEvent(this.unit, record.kind === "action" ? EventType.ComputerActionChanged : EventType.ComputerGrantChanged, record.id, { session_id: record.sessionId, ...(record.kind === "action" ? { action_id: record.id } : { grant_id: record.id }), revision: record.revision, state: record.state.phase, ...(outcome === undefined ? {} : { outcome }) });
  }
}
