import { EventType } from "@agent-harness/event-bus";
import type { AutomationRun, AutomationGrant, AutomationArtifact, AutomationArtifactWrite, IAutomationRunRepository, IAutomationGrantRepository, IAutomationArtifactRepository } from "@agent-harness/sessions";
import { AutomationRunEntity, AutomationGrantEntity, AutomationArtifactEntity, AutomationArtifactWriteEntity } from "../EntitiesAutomation";
import { SessionFileEntity } from "../EntitiesFiles";
import type { MikroUnit } from "../Unit";
import { emitEvent } from "./Emit";

const runRow = (record: AutomationRun) => ({ id: record.id, tenant: record.tenant, sessionId: record.sessionId, callerId: record.callerId, requestId: record.requestId, revision: record.revision, phase: record.state.phase, grantId: record.snapshot.grantId, record });
const grantRow = (record: AutomationGrant) => ({ id: record.id, tenant: record.tenant, sessionId: record.sessionId, callerId: record.callerId, requestId: record.requestId, revision: record.revision, phase: record.state.kind, record });
const writeRow = (record: AutomationArtifactWrite) => ({ id: record.id, tenant: record.tenant, sessionId: record.sessionId, runId: record.runId, sha256: record.sha256, bytes: record.candidate.bytes, phase: record.state.kind, revision: record.revision, record });

export class MikroAutomationRuns implements IAutomationRunRepository {
  constructor(private readonly unit: MikroUnit) {}
  async get(id: string): Promise<AutomationRun | null> { return (await this.unit.one<{ record: AutomationRun }>(AutomationRunEntity, { id }))?.record ?? null; }
  async byGrant(grantId: string): Promise<AutomationRun | null> { return (await this.unit.one<{ record: AutomationRun }>(AutomationRunEntity, { grantId }))?.record ?? null; }
  async byRequest(tenant: string, sessionId: string, callerId: string, requestId: string): Promise<AutomationRun | null> { return (await this.unit.one<{ record: AutomationRun }>(AutomationRunEntity, { tenant, sessionId, callerId, requestId }))?.record ?? null; }
  async add(run: AutomationRun): Promise<AutomationRun> {
    const result = await this.unit.use(em => em.createQueryBuilder(AutomationRunEntity).insert(runRow(run) as never).onConflict().ignore().execute("run"));
    const stored = await this.byRequest(run.tenant, run.sessionId, run.callerId, run.requestId) ?? await this.byGrant(run.snapshot.grantId);
    if (!stored) throw new Error("automation run insert has no durable identity");
    if (result.affectedRows === 1) await this.changed(run);
    return stored;
  }
  async replace(run: AutomationRun, expectedRevision: number): Promise<boolean> {
    if (!(await this.unit.race(AutomationRunEntity, { id: run.id, tenant: run.tenant, revision: expectedRevision }, runRow(run)))) return false;
    await this.changed(run); return true;
  }
  async list(sessionId: string, limit: number, cursor?: string): Promise<AutomationRun[]> {
    return (await this.unit.rows<{ record: AutomationRun }>(AutomationRunEntity, { sessionId, ...(cursor === undefined ? {} : { id: { $gt: cursor } }) }, { orderBy: { id: "asc" }, limit })).map(row => row.record);
  }
  async active(tenant: string, limit: number, cursor?: string): Promise<AutomationRun[]> { return (await this.unit.rows<{ record: AutomationRun }>(AutomationRunEntity, { tenant, phase: { $ne: "terminal" }, ...(cursor === undefined ? {} : { id: { $gt: cursor } }) }, { orderBy: { id: "asc" }, limit })).map(row => row.record); }
  async hasActive(sessionId: string): Promise<boolean> { return await this.unit.count(AutomationRunEntity, { sessionId, phase: { $ne: "terminal" } }) > 0; }
  private async changed(run: AutomationRun): Promise<void> {
    if (!run.sessionId) throw new Error("automation run requires a session");
    await emitEvent(this.unit, EventType.AutomationRunChanged, run.id, { session_id: run.sessionId, run_id: run.id, revision: run.revision, phase: run.state.phase });
  }
}
export class MikroAutomationGrants implements IAutomationGrantRepository {
  constructor(private readonly unit: MikroUnit) {}
  async get(id: string): Promise<AutomationGrant | null> { return (await this.unit.one<{ record: AutomationGrant }>(AutomationGrantEntity, { id }))?.record ?? null; }
  async byRequest(tenant: string, sessionId: string, callerId: string, requestId: string): Promise<AutomationGrant | null> { return (await this.unit.one<{ record: AutomationGrant }>(AutomationGrantEntity, { tenant, sessionId, callerId, requestId }))?.record ?? null; }
  async add(grant: AutomationGrant): Promise<AutomationGrant> {
    const result = await this.unit.use(em => em.createQueryBuilder(AutomationGrantEntity).insert(grantRow(grant) as never).onConflict(["tenant", "sessionId", "callerId", "requestId"]).ignore().execute("run"));
    const stored = await this.byRequest(grant.tenant, grant.sessionId, grant.callerId, grant.requestId);
    if (!stored) throw new Error("automation grant insert has no durable identity");
    if (result.affectedRows === 1) await this.changed(grant);
    return stored;
  }
  async replace(grant: AutomationGrant, expectedRevision: number): Promise<boolean> {
    if (!(await this.unit.race(AutomationGrantEntity, { id: grant.id, tenant: grant.tenant, revision: expectedRevision }, grantRow(grant)))) return false;
    await this.changed(grant); return true;
  }
  async list(sessionId: string, limit: number): Promise<AutomationGrant[]> { return (await this.unit.rows<{ record: AutomationGrant }>(AutomationGrantEntity, { sessionId }, { orderBy: { id: "asc" }, limit })).map(row => row.record); }
  private async changed(grant: AutomationGrant): Promise<void> {
    if (!grant.sessionId) throw new Error("automation grant requires a session");
    await emitEvent(this.unit, EventType.AutomationGrantChanged, grant.id, { session_id: grant.sessionId, grant_id: grant.id, revision: grant.revision, state: grant.state.kind });
  }
}
export class MikroAutomationArtifacts implements IAutomationArtifactRepository {
  constructor(private readonly unit: MikroUnit) {}
  async get(id: string): Promise<AutomationArtifact | null> { return (await this.unit.one<{ record: AutomationArtifact }>(AutomationArtifactEntity, { id }))?.record ?? null; }
  async list(runId: string): Promise<AutomationArtifact[]> { return (await this.unit.rows<{ record: AutomationArtifact }>(AutomationArtifactEntity, { runId }, { orderBy: { id: "asc" } })).map(row => row.record); }
  async add(record: AutomationArtifact): Promise<void> {
    if (!record.sessionId) throw new Error("automation artifact requires a session");
    await this.unit.insert(AutomationArtifactEntity, { id: record.id, tenant: record.tenant, sessionId: record.sessionId, runId: record.runId, sha256: record.sha256, blobKey: record.blobKey, record });
    await emitEvent(this.unit, EventType.AutomationArtifactChanged, record.id, { session_id: record.sessionId, run_id: record.runId, artifact_id: record.id });
  }
  async reserve(write: AutomationArtifactWrite): Promise<void> { await this.unit.insert(AutomationArtifactWriteEntity, writeRow(write)); }
  async write(id: string): Promise<AutomationArtifactWrite | null> { return (await this.unit.one<{ record: AutomationArtifactWrite }>(AutomationArtifactWriteEntity, { id }))?.record ?? null; }
  async replaceWrite(write: AutomationArtifactWrite, expectedRevision: number): Promise<boolean> { return (await this.unit.race(AutomationArtifactWriteEntity, { id: write.id, revision: expectedRevision }, writeRow(write))) > 0; }
  async pending(limit: number): Promise<AutomationArtifactWrite[]> { return (await this.unit.rows<{ record: AutomationArtifactWrite }>(AutomationArtifactWriteEntity, { phase: { $nin: ["attached", "cleaned"] } }, { limit, orderBy: { id: "asc" } })).map(row => row.record); }
  async blobReferences(tenant: string, blobKey: string): Promise<number> { return this.unit.count(AutomationArtifactEntity, { tenant, blobKey }); }
  async stagingReferences(tenant: string, sha256: string, exceptId: string): Promise<number> { return this.unit.count(AutomationArtifactWriteEntity, { tenant, sha256, id: { $ne: exceptId }, phase: { $nin: ["attached", "cleaned"] } }); }
  async hasPending(sessionId: string): Promise<boolean> { return await this.unit.count(AutomationArtifactWriteEntity, { sessionId, phase: { $nin: ["attached", "cleaned"] } }) > 0; }
  async stagedUsage(runId: string, exceptId: string): Promise<{ count: number; bytes: number }> {
    const rows = await this.unit.use(em => em.createQueryBuilder(AutomationArtifactWriteEntity).select(["bytes"]).where({ runId, id: { $ne: exceptId }, phase: { $nin: ["attached", "cleaned"] } }).execute<{ bytes: number }[]>("all"));
    return { count: rows.length, bytes: rows.reduce((sum, row) => sum + row.bytes, 0) };
  }
  async deleteForSession(sessionId: string) {
    const records = (await this.unit.rows<{ record: AutomationArtifact }>(AutomationArtifactEntity, { sessionId })).map(row => row.record);
    await this.unit.delete(AutomationArtifactEntity, { sessionId });
    await this.unit.delete(AutomationArtifactWriteEntity, { sessionId, phase: { $in: ["attached", "cleaned"] } });
    const blobs = new Map<string, { tenant: string; sha256: string; storeKey: string }>();
    for (const artifact of records) {
      const liveFiles = await this.unit.count(SessionFileEntity, { tenant: artifact.tenant, sha256: artifact.sha256, deletedAt: null });
      if (liveFiles === 0 && await this.unit.count(AutomationArtifactEntity, { tenant: artifact.tenant, sha256: artifact.sha256 }) === 0 && await this.stagingReferences(artifact.tenant, artifact.sha256, "") === 0) blobs.set(`${artifact.tenant}\0${artifact.blobKey}`, { tenant: artifact.tenant, sha256: artifact.sha256, storeKey: artifact.blobKey });
    }
    return [...blobs.values()];
  }
}
