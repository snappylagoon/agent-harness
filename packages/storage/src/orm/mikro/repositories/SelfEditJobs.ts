import type { SelfEditJob } from "@agent-harness/core";
import { EventType } from "@agent-harness/event-bus";
import type { ISelfEditJobs } from "@agent-harness/sessions";
import { selfEditJobRecord, type SelfEditJobRecord } from "@agent-harness/sessions";
import { SelfEditJobEntity } from "../EntitiesSelfEdit";
import type { MikroUnit } from "../Unit";
import { emitEvent } from "./Emit";
export class MikroSelfEditJobs implements ISelfEditJobs {
  constructor(private readonly unit: MikroUnit) {}
  async get(tenant: string, jobId: string): Promise<SelfEditJob | null> {
    return (await this.unit.one<SelfEditJobRecord>(SelfEditJobEntity, { tenant, jobId }))?.job ?? null;
  }
  async byRequest(tenant: string, callerId: string, requestId: string): Promise<SelfEditJob | null> {
    return (await this.unit.one<SelfEditJobRecord>(SelfEditJobEntity, { tenant, callerId, requestId }))?.job ?? null;
  }
  async page(tenant: string, afterJobId: string | null, limit: number): Promise<readonly SelfEditJob[]> {
    if (!tenant.trim() || tenant !== tenant.trim() || /[\x00-\x1f\x7f]/.test(tenant) || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error("self_edit_scan_invalid");
    const records = await this.unit.rows<SelfEditJobRecord>(SelfEditJobEntity, { tenant, ...(afterJobId === null ? {} : { jobId: { $gt: afterJobId } }) }, { orderBy: { jobId: "asc" }, limit });
    return records.map(record => record.job);
  }
  async add(job: SelfEditJob): Promise<SelfEditJob> {
    const inserted = await this.unit.use(em => em.createQueryBuilder(SelfEditJobEntity).insert(selfEditJobRecord(job) as never)
      .onConflict(["tenant", "callerId", "requestId"]).ignore().execute("run"));
    const stored = await this.byRequest(job.tenant, job.callerId, job.requestId);
    if (!stored) throw new Error("self-edit insert has no durable identity");
    if (inserted.affectedRows === 1) await this.emit(job);
    return stored;
  }
  async update(job: SelfEditJob, expectedRevision: number): Promise<boolean> {
    const changed = await this.unit.race(SelfEditJobEntity, { tenant: job.tenant, jobId: job.jobId, revision: expectedRevision }, selfEditJobRecord(job));
    if (changed === 0) return false;
    await this.emit(job);
    return true;
  }
  private async emit(job: SelfEditJob): Promise<void> {
    await emitEvent(this.unit, EventType.SelfEditJobChanged, job.jobId, {
      session_id: job.sessionId, job_id: job.jobId, attempt: job.attempt, revision: job.revision, phase: job.phase,
    });
  }
}
