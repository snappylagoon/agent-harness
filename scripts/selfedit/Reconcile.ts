import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { SelfEditEventKind as E, SelfEditPhase as P, type SelfEditFact, type SelfEditJob } from "@agent-harness/core";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import type { ISessionUnitOfWork } from "@agent-harness/sessions";
import { SelfEditJobsService } from "@agent-harness/sessions/services";
import { SupervisorEffectKind as K, SupervisorPhase as S, SupervisorResultKind as R, sameSupervisorIdentity, type SupervisorReceipt } from "./SupervisorContract";
import type { SupervisorJournal } from "./SupervisorJournal";

/** Private native evidence. Endpoint generations are per launch, separate from the canonical job lease. */
export type SelfEditRuntimeAcceptance = {
  supervisorReceiptId: string;
  connectionRef: string;
  generation: number;
  sessionId: string;
  cursor: number;
  process: { pid: number; createdAt: string };
};
export type SelfEditSupervisorCatchUp = {
  tenant: string;
  jobId: string;
  journal: SupervisorJournal;
  unitOfWork(): Promise<ISessionUnitOfWork>;
  /** Queries the actual surviving owner and its saved ACK, including birth identity; must not open another database writer. */
  assertAcceptance(acceptance: SelfEditRuntimeAcceptance): Promise<void>;
  acceptance: SelfEditRuntimeAcceptance;
};
export type SelfEditSupervisorRecovery = Pick<SelfEditSupervisorCatchUp, "tenant" | "jobId" | "journal" | "unitOfWork"> & {
  /** Current native owner validates this exact accepted job identity; no PID-only liveness. */
  assertOwner(): Promise<void>;
};
const forward = [K.Drain, K.StopOld, K.Snapshot, K.Activate, K.StartNew, K.Check] as const;
function refuse(): never { throw new Error("self_edit_supervisor_evidence_invalid"); }

/** Unknown external ownership is an observable recovery requirement, never evidence of a successful rollback. */
export async function commitSelfEditSupervisorRecovery(input: SelfEditSupervisorRecovery): Promise<SelfEditJob> {
  await input.assertOwner();
  const last = input.journal.latest;
  if (!last || last.phase !== S.RecoveryRequired || last.request.jobId !== input.jobId) refuse();
  await using uow = await input.unitOfWork();
  try {
    const job = await uow.selfEditJobs.get(input.tenant, input.jobId);
    if (!job || job.attempt !== last.request.attempt || job.leaseGeneration !== last.request.leaseGeneration || job.target.deploymentId !== last.request.deploymentId) refuse();
    const resultReceiptId = `supervisor:${last.receiptId}:${last.revision}`;
    if (job.phase === P.RecoveryRequired && job.resultReceiptId === resultReceiptId) { await uow.commit(); return job; }
    if (job.phase !== P.Handoff && !("runtime" in job)) refuse();
    const source = job.phase === P.Handoff ? job.source : job.runtime;
    if (source.artifactDigest !== last.request.artifactDigest || (job.phase !== P.Handoff && job.runtime.supervisorReceiptId !== last.receiptId)) refuse();
    const service = new SelfEditJobsService({ uow, tenant: input.tenant, access: new OwnerOnly(input.tenant) });
    const next = await service.apply({ kind: E.SupervisorRecoveryRequired, payload: { resultReceiptId }, eventId: randomUUID(),
      jobId: job.jobId, attempt: job.attempt, expectedRevision: job.revision, leaseGeneration: job.leaseGeneration, occurredAt: new Date().toISOString() });
    await input.assertOwner();
    if (!isDeepStrictEqual(input.journal.latest, last)) refuse();
    await uow.commit();
    return next;
  } catch (error) { await uow.rollback(); throw error; }
}

/**
 * Health and continuity ACK precede this one transaction; admission release follows its successful commit.
 * The external journal remains authoritative while the old engine/database writer is absent.
 * No endpoint credentials or process diagnostics are copied into canonical facts or public events.
 */
export async function commitSelfEditSupervisorResult(input: SelfEditSupervisorCatchUp): Promise<SelfEditJob> {
  const { acceptance } = input;
  if (!input.tenant.trim() || !input.jobId.trim() || !/^[A-Za-z0-9_.:-]{1,128}$/.test(acceptance.connectionRef) ||
    !Number.isSafeInteger(acceptance.generation) || acceptance.generation < 1 || !Number.isSafeInteger(acceptance.cursor) || acceptance.cursor < 0 ||
    !Number.isSafeInteger(acceptance.process.pid) || acceptance.process.pid < 1 || !/^[0-9]{1,24}$/.test(acceptance.process.createdAt)) refuse();
  await input.assertAcceptance(acceptance);
  await using uow = await input.unitOfWork();
  try {
    const stored = await uow.selfEditJobs.get(input.tenant, input.jobId);
    if (!stored) refuse();
    let job: SelfEditJob = stored;
    if (job.sessionId !== acceptance.sessionId) refuse();
    const history = input.journal.history;
    const last = history.at(-1);
    if (!last || last.receiptId !== acceptance.supervisorReceiptId || last.request.jobId !== job.jobId || last.request.attempt !== job.attempt ||
      last.request.deploymentId !== job.target.deploymentId || last.request.leaseGeneration !== job.leaseGeneration) refuse();
    const receipts = history.filter(row => sameSupervisorIdentity(row.request, last.request));
    if (!receipts.length || receipts[0]!.phase !== S.Accepted || receipts.some(row => row.receiptId !== last.receiptId || !isDeepStrictEqual(row.request, last.request))) refuse();
    const resultReceiptId = `supervisor:${last.receiptId}:${last.revision}`;
    if (job.phase === P.Completed || job.phase === P.RolledBack) {
      if (job.resultReceiptId !== resultReceiptId) refuse();
      await input.assertAcceptance(acceptance);
      if (!isDeepStrictEqual(input.journal.latest, last)) refuse();
      await uow.commit();
      return job;
    }
    if (job.phase !== P.Handoff && job.phase !== P.Draining && job.phase !== P.Activating && job.phase !== P.Checking && job.phase !== P.RollingBack) refuse();
    const source = job.phase === P.Handoff ? job.source : job.runtime;
    if (source.artifactDigest !== last.request.artifactDigest || (job.phase !== P.Handoff && job.runtime.supervisorReceiptId !== last.receiptId)) refuse();
    const rollback = last.phase === S.Settled && last.effect.kind === K.Rollback && last.result.kind === R.Applied;
    const cancelledRollback = last.phase === S.Cancelled && receipts.some(row => row.phase === S.Pending && row.effect.kind === K.Rollback);
    if (!rollback && !cancelledRollback && !(last.phase === S.Settled && last.effect.kind === K.Check && last.result.kind === R.Applied && !last.cancelRequestId)) refuse();
    const applied = receipts.filter((row): row is Extract<SupervisorReceipt, { phase: "effect_settled" }> => row.phase === S.Settled && row.result.kind === R.Applied);
    if (!rollback && !cancelledRollback) {
      const completedForward = applied.filter(row => row.effect.kind !== K.Rollback);
      const checked = completedForward.at(-1);
      const started = completedForward[4];
      if (!isDeepStrictEqual(completedForward.map(row => row.effect.kind), forward) ||
        !checked || checked.result.kind !== R.Applied || !isDeepStrictEqual(checked.result.process, acceptance.process) ||
        !started || started.result.kind !== R.Applied || !isDeepStrictEqual(started.result.process, acceptance.process)) refuse();
    } else if (last.phase === S.Settled && last.result.kind === R.Applied && last.result.process && !isDeepStrictEqual(last.result.process, acceptance.process)) refuse();
    const service = new SelfEditJobsService({ uow, tenant: input.tenant, access: new OwnerOnly(input.tenant) });
    const apply = async (fact: SelfEditFact) => {
      return service.apply({ ...fact, eventId: randomUUID(), jobId: job.jobId, attempt: job.attempt,
        expectedRevision: job.revision, leaseGeneration: job.leaseGeneration, occurredAt: new Date().toISOString() });
    };
    if (job.phase === P.Handoff) job = await apply({ kind: E.SupervisorAccepted, payload: { supervisorReceiptId: last.receiptId } });
    if (rollback || cancelledRollback) {
      if (job.phase !== P.RollingBack) job = await apply({ kind: E.StepFailed, payload: { failureCode: "runtime_rolled_back" } });
      job = await apply({ kind: E.OldHealthAndRebindAccepted, payload: { resultReceiptId } });
    } else {
      if (job.phase === P.Draining) job = await apply({ kind: E.OldExitAndSnapshotVerified, payload: {} });
      if (job.phase === P.Activating) job = await apply({ kind: E.NewEngineStarted, payload: {} });
      if (job.phase !== P.Checking) refuse();
      job = await apply({ kind: E.HealthAndRebindAccepted, payload: { resultReceiptId } });
    }
    await input.assertAcceptance(acceptance);
    if (!isDeepStrictEqual(input.journal.latest, last)) refuse();
    await uow.commit();
    return job;
  } catch (error) {
    await uow.rollback();
    throw error;
  }
}
