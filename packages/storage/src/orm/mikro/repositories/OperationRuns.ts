/** `MikroSessionOperationRunRepository`: `ISessionOperationRunRepository` over MikroORM (the run record). */

import {
  agreementOf,
  calibrationBins,
  latencyAndCostOf,
  type AgreementReport,
  type CalibrationBin,
  type CalibrationSample,
  type LatencyAndCost,
  type OperationId,
  OperationAttemptStatus,
} from "@agent-harness/core";
import type { SessionOperationAttempt, SessionOperationRun } from "@agent-harness/sessions";
import type { ISessionOperationRunRepository, OperationRunQuery } from "@agent-harness/sessions/repositories/OperationRuns";
import { SessionOperationAttemptEntity, SessionOperationRunEntity } from "../Entities";
import type { MikroUnit } from "../Unit";

const NEWEST_FIRST = [{ startedAt: "desc" }, { id: "desc" }];

export class MikroSessionOperationRunRepository implements ISessionOperationRunRepository {
  constructor(private readonly unit: MikroUnit) {}

  async insertRun(run: SessionOperationRun, attempts: readonly SessionOperationAttempt[]): Promise<boolean> {
    if ((await this.unit.one<SessionOperationRun>(SessionOperationRunEntity, { id: run.id })) !== null) {
      return false; // recorded before
    }
    await this.unit.insert(SessionOperationRunEntity, run); // the run before its attempts
    for (const attempt of attempts) {
      await this.unit.insert(SessionOperationAttemptEntity, attempt);
    }
    return true;
  }

  async get(id: string): Promise<SessionOperationRun | null> {
    return await this.unit.one<SessionOperationRun>(SessionOperationRunEntity, { id });
  }

  async list(query: OperationRunQuery): Promise<SessionOperationRun[]> {
    const where: Record<string, unknown> = { sessionId: query.sessionId };
    if (query.aspect !== undefined) {
      where.aspect = query.aspect;
    }
    if (query.operation !== undefined) {
      where.operation = query.operation;
    }
    if (query.status !== undefined) {
      where.status = query.status;
    }
    if (query.turnId !== undefined) {
      where.turnId = query.turnId;
    }
    if (query.before !== undefined) {
      where.startedAt = { $lt: query.before };
    }
    return await this.unit.rows<SessionOperationRun>(SessionOperationRunEntity, where, { orderBy: NEWEST_FIRST, limit: query.limit });
  }

  async recent(query: { readonly sessionId: string; readonly aspect: string; readonly operation?: OperationId; readonly limit: number }): Promise<SessionOperationRun[]> {
    return await this.list(query);
  }

  async attemptsFor(runId: string): Promise<SessionOperationAttempt[]> {
    return await this.unit.rows<SessionOperationAttempt>(SessionOperationAttemptEntity, { runId }, { orderBy: { n: "asc" } });
  }

  async listAttempts(query: { readonly operation: OperationId; readonly since: Date }): Promise<SessionOperationAttempt[]> {
    const runs = await this.unit.rows<{ id: string }>(SessionOperationRunEntity, { operation: query.operation, startedAt: { $gte: query.since } });
    if (runs.length === 0) {
      return [];
    }
    return await this.unit.rows<SessionOperationAttempt>(
      SessionOperationAttemptEntity,
      { runId: { $in: runs.map((run) => run.id) } },
      { orderBy: [{ runId: "asc" }, { n: "asc" }] },
    );
  }

  async purgeOperationFeatures(olderThan: Date): Promise<number> {
    const runs = await this.unit.rows<{ id: string }>(SessionOperationRunEntity, { startedAt: { $lt: olderThan } });
    if (runs.length === 0) {
      return 0;
    }
    return await this.unit.update(SessionOperationAttemptEntity, { runId: { $in: runs.map((run) => run.id) }, features: { $ne: null } }, { features: null });
  }

  /** The shadow attempts of `operation` (of `model` when given) that have a decided attempt in their run, with the run's decided answer. */
  private async samples(operation: OperationId, model: string | undefined, since: Date | undefined): Promise<CalibrationSample[]> {
    const where: Record<string, unknown> = { operation };
    if (since !== undefined) {
      where.startedAt = { $gte: since };
    }
    const runs = await this.unit.rows<SessionOperationRun>(SessionOperationRunEntity, where);
    if (runs.length === 0) {
      return [];
    }
    const resultOf = new Map(runs.map((run) => [run.id, run.result]));
    const attempts = await this.unit.rows<SessionOperationAttempt>(SessionOperationAttemptEntity, { runId: { $in: runs.map((run) => run.id) } });
    const decided = new Set(attempts.filter((attempt) => !attempt.shadow && attempt.status === OperationAttemptStatus.Ok).map((attempt) => attempt.runId));
    return attempts
      .filter((attempt) => attempt.shadow && decided.has(attempt.runId) && (model === undefined || attempt.model === model))
      .map((attempt) => ({
        shadowValue: (attempt.features as { answer?: unknown } | null)?.answer,
        decidedValue: resultOf.get(attempt.runId) ?? undefined,
        confidence: attempt.confidence,
        latencyMs: attempt.latencyMs,
        cost: attempt.usage.cost ?? null,
      }));
  }

  async agreement(query: { readonly operation: OperationId; readonly shadowModel?: string; readonly since?: Date }): Promise<AgreementReport> {
    return agreementOf(await this.samples(query.operation, query.shadowModel, query.since));
  }

  async calibration(query: { readonly operation: OperationId; readonly model: string; readonly bins?: number; readonly since?: Date }): Promise<CalibrationBin[]> {
    return calibrationBins(await this.samples(query.operation, query.model, query.since), query.bins ?? 10);
  }

  async latencyAndCost(query: { readonly operation: OperationId; readonly model: string }): Promise<LatencyAndCost> {
    const runs = await this.unit.rows<{ id: string }>(SessionOperationRunEntity, { operation: query.operation });
    if (runs.length === 0) {
      return latencyAndCostOf([]);
    }
    const attempts = await this.unit.rows<SessionOperationAttempt>(SessionOperationAttemptEntity, { runId: { $in: runs.map((run) => run.id) }, model: query.model });
    return latencyAndCostOf(attempts.map((attempt) => ({ latencyMs: attempt.latencyMs, cost: attempt.usage.cost ?? null })));
  }
}
