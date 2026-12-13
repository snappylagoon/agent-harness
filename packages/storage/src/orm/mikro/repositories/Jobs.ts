/**
 * `MikroSessionJobRepository`: `ISessionJobRepository` over MikroORM (all eleven methods).
 *
 * `finish`, `markLost` and `claimDelivery` are each one conditional `UPDATE` (`em.nativeUpdate` with a where clause) whose
 * count says who won, never a read, a change and a flush through an identity map.
 */

import { type SessionJob, type SessionJobDelivery, deliveryLeaseCutoff } from "@agent-harness/sessions";
import type { ISessionJobRepository } from "@agent-harness/sessions/repositories/Jobs";
import { AiJobState } from "@agent-harness/agent/tools/Jobs";
import { EventType } from "@agent-harness/event-bus";
import { SessionJobEntity } from "../Entities";
import type { MikroUnit } from "../Unit";
import { emitEvent } from "./Emit";
import { without } from "./Support";

const KIND = "job";

/** job.* and, for a sub-agent job, delegate.* of the same change. */
async function emitJob(unit: MikroUnit, job: SessionJob, started: boolean): Promise<void> {
  const done = !started;
  const jobType = started ? EventType.JobStarted : job.state === AiJobState.Succeeded || job.state === AiJobState.Canceled ? EventType.JobFinished : EventType.JobFailed;
  await emitEvent(unit, jobType, job.id, { job_id: job.id, session_id: job.sessionId, status: job.state });
  if (job.childSessionId !== null) {
    await emitEvent(unit, done ? EventType.DelegateFinished : EventType.DelegateStarted, job.childSessionId, {
      session_id: job.childSessionId,
      parent_session_id: job.sessionId,
      job_id: job.id,
      status: job.state,
    });
  }
}

export class MikroSessionJobRepository implements ISessionJobRepository {
  constructor(private readonly unit: MikroUnit) {}

  /** The loaded job, if there is one, shows what an atomic update wrote. */
  private async changed(happened: boolean, jobId: string): Promise<boolean> {
    if (happened) {
      this.unit.refresh(KIND, jobId, await this.unit.one<SessionJob>(SessionJobEntity, { id: jobId }));
    }
    return happened;
  }

  async add(job: SessionJob): Promise<void> {
    await this.unit.insert(SessionJobEntity, job);
    await emitJob(this.unit, job, true);
    this.unit.remember(KIND, job.id, job);
  }

  /** `lock` is `FOR UPDATE` over PostgreSQL, a no-op over SQLite (one writer). */
  async get(jobId: string, options: { readonly lock?: boolean } = {}): Promise<SessionJob | null> {
    const found = await this.unit.one<SessionJob>(SessionJobEntity, { id: jobId }, options.lock === true ? "update" : undefined);
    return found === null ? null : this.unit.remember(KIND, jobId, found);
  }

  async save(job: SessionJob): Promise<void> {
    await this.unit.update(SessionJobEntity, { id: job.id }, without(job, "id"));
    this.unit.remember(KIND, job.id, job);
  }

  async listBySession(
    sessionId: string,
    options: { readonly states?: readonly AiJobState[]; readonly limit?: number } = {},
  ): Promise<readonly SessionJob[]> {
    const states = options.states ?? [];
    return await this.unit.rows<SessionJob>(
      SessionJobEntity,
      states.length > 0 ? { sessionId, state: { $in: [...states] } } : { sessionId },
      { orderBy: { startedAt: "desc" }, limit: options.limit ?? 200 },
    );
  }

  async running(options: { readonly limit?: number } = {}): Promise<readonly SessionJob[]> {
    return await this.unit.rows<SessionJob>(
      SessionJobEntity,
      { state: AiJobState.Running },
      { orderBy: { startedAt: "asc" }, limit: options.limit ?? 1000 },
    );
  }

  async runningOf(workerId: string): Promise<readonly SessionJob[]> {
    return await this.unit.rows<SessionJob>(SessionJobEntity, { state: AiJobState.Running, workerId }, { orderBy: { startedAt: "asc" } });
  }

  async finish(
    jobId: string,
    end: { readonly state: AiJobState; readonly output?: string | null; readonly error?: string | null; readonly at: Date },
  ): Promise<boolean> {
    const changed = await this.unit.race(
      SessionJobEntity,
      { id: jobId, state: AiJobState.Running },
      { state: end.state, output: end.output ?? null, error: end.error ?? null, finishedAt: end.at },
    );
    const happened = await this.changed(changed > 0, jobId);
    if (happened) {
      const job = await this.unit.one<SessionJob>(SessionJobEntity, { id: jobId });
      if (job !== null) {
        await emitJob(this.unit, job, false);
      }
    }
    return happened;
  }

  async markLost(jobId: string, at: Date): Promise<boolean> {
    return await this.finish(jobId, { state: AiJobState.Lost, at });
  }

  async claimDelivery(jobId: string, at: Date): Promise<boolean> {
    const changed = await this.unit.race(
      SessionJobEntity,
      // never claimed, or claimed and abandoned (the lease lapsed with no delivery recorded): the claim is one conditional update
      {
        id: jobId,
        state: { $ne: AiJobState.Running },
        $or: [{ deliveredAt: null }, { delivery: null, deliveredAt: { $lte: deliveryLeaseCutoff(at) } }],
      },
      { deliveredAt: at },
    );
    return await this.changed(changed > 0, jobId);
  }

  async recordDelivery(jobId: string, delivery: SessionJobDelivery, deliveredTurnId: string | null): Promise<void> {
    await this.unit.update(SessionJobEntity, { id: jobId }, { delivery, deliveredTurnId });
    await this.changed(true, jobId);
  }

  async undelivered(options: { readonly limit?: number; readonly at?: Date } = {}): Promise<readonly SessionJob[]> {
    const at = options.at ?? this.unit.now();
    return await this.unit.rows<SessionJob>(
      SessionJobEntity,
      {
        state: { $ne: AiJobState.Running },
        $or: [{ deliveredAt: null }, { delivery: null, deliveredAt: { $lte: deliveryLeaseCutoff(at) } }],
      },
      { orderBy: { finishedAt: "asc" }, limit: options.limit ?? 200 },
    );
  }
}
