/** Actual short Runtime catch-up binding. Desktop ACK/admission checks remain inside the measured worker. */
import { z } from "zod";
import { isDeepStrictEqual } from "node:util";
import { join } from "node:path";
import { constants, copyFileSync, statSync } from "node:fs";
import { SelfEditPhase as P } from "@agent-harness/core";
import type { SelfEditJob } from "@agent-harness/core";
import { managedDesktopOffer } from "@agent-harness/app/sidecar/Managed";
import type { ManagedDesktopOffer } from "@agent-harness/app/sidecar/Managed";
import type { SelfEditDriverExecution } from "./DriverRegistration";
import type { SelfEditDriverPorts, DriverCanonicalRead, DriverRecovery } from "./Driver";
import { runtimeWorkerEnvelopeSchema, runtimeWorkerResultSchema } from "./RuntimeWorker";
import { runDriverRuntimeWorker, driverRuntimeSnapshot } from "./DriverRuntime";
import { sourceWorkerFileReferenceSchema, readSourceWorkerReference, readSourceWorkerOperation, sourceWorkerOwnedPath } from "./SourceWorker";
import { assertSwapFile, flushSwapFile, swapDigest } from "./SwapFiles";

type Reference = { path: string; digest: string };
type Plan = Extract<DriverRecovery, { kind: "catch_up" }>;
export function driverCatchUpOffer(job: SelfEditJob, input: ManagedDesktopOffer): ManagedDesktopOffer {
  const offer = managedDesktopOffer(input);
  if (![P.Handoff, P.Draining, P.Activating, P.Checking, P.RollingBack].some(phase => phase === job.phase) || offer.clientTier !== "desktop" ||
    offer.context.kind !== "job" || offer.context.jobId !== job.jobId || offer.context.attempt !== job.attempt || offer.context.sessionId !== job.sessionId) throw new Error("driver_catch_up_scope_unconfirmed");
  return offer;
}

export function bindDriverCatchUp(input: { execution: Pick<Extract<SelfEditDriverExecution, { kind: "self_edit" }>, "configuration" | "runtimeWorker">;
  envelope(read: DriverCanonicalRead, plan: Plan, signal: AbortSignal): Promise<Reference>;
  readCanonical: SelfEditDriverPorts["readCanonical"] }): SelfEditDriverPorts["catchUp"] {
  const execution = z.object({ configuration: sourceWorkerFileReferenceSchema, runtimeWorker: sourceWorkerFileReferenceSchema }).parse(input.execution);
  const { envelope: makeEnvelope, readCanonical } = input;
  return async (read, inputPlan, signal) => {
    try {
      read = structuredClone(read); const plan = structuredClone(inputPlan), offer = driverCatchUpOffer(read.job, plan.offer);
      sourceWorkerFileReferenceSchema.parse(plan.journal); signal.throwIfAborted();
      const reference = sourceWorkerFileReferenceSchema.parse(await makeEnvelope(structuredClone(read), structuredClone(plan), signal));
      const envelope = runtimeWorkerEnvelopeSchema.parse(await readSourceWorkerReference(reference));
      if (envelope.kind !== "commit_runtime" || envelope.jobId !== read.job.jobId || envelope.tenant !== read.job.tenant ||
        envelope.deploymentId !== read.job.target.deploymentId || envelope.config.digest !== execution.configuration.digest ||
        !isDeepStrictEqual(envelope.offer, offer) || envelope.journal.digest !== plan.journal.digest ||
        envelope.engine.generation !== offer.generation || !isDeepStrictEqual(envelope.engine.process, offer.process)) throw new Error();
      sourceWorkerOwnedPath(join(envelope.custody.roots.deploymentRoot, "jobs", read.job.jobId), plan.journal.path);
      sourceWorkerOwnedPath(envelope.operation.directory, envelope.journal.path);
      // Exclusive creation rejects every existing leaf, including case aliases and hard links to the live journal.
      // A retry gets a new operation-local snapshot; an existing artifact never substitutes for this copy.
      assertSwapFile(envelope.journal.path);
      if (swapDigest(plan.journal.path) !== plan.journal.digest) throw new Error();
      copyFileSync(plan.journal.path, envelope.journal.path, constants.COPYFILE_EXCL);
      flushSwapFile(envelope.journal.path);
      if (statSync(envelope.journal.path).nlink !== 1 || swapDigest(envelope.journal.path) !== plan.journal.digest) throw new Error();
      const intent = await readSourceWorkerOperation(envelope.operation.intent, envelope.operation.directory);
      if (intent.jobId !== read.job.jobId || intent.sessionId !== read.job.sessionId || intent.attempt !== read.job.attempt) throw new Error();
      const current = await readCanonical(read.job.jobId, signal, { sessionId: read.job.sessionId, attempt: read.job.attempt }); signal.throwIfAborted();
      if (!isDeepStrictEqual(current.job, read.job) || swapDigest(plan.journal.path) !== plan.journal.digest) throw new Error();
      const completed = await runDriverRuntimeWorker({ manifest: execution.runtimeWorker, envelope: reference, signal });
      const result = runtimeWorkerResultSchema.parse(await readSourceWorkerReference(completed.completion.references.result, 1024 * 1024));
      const snapshot = driverRuntimeSnapshot(result, envelope, intent, completed.completion.operation);
      if (result.kind !== "runtime_committed" || result.job.tenant !== read.job.tenant || result.job.target.deploymentId !== read.job.target.deploymentId ||
        result.job.attempt !== read.job.attempt || result.job.revision < read.job.revision ||
        result.job.phase !== P.Completed && result.job.phase !== P.RolledBack || !isDeepStrictEqual(snapshot, completed.completion.snapshot)) throw new Error();
      signal.throwIfAborted();
      return { job: result.job, terminalUsage: result.terminalUsage, completion: completed.completion, reference: completed.reference };
    } catch { throw new Error("driver_catch_up_unconfirmed"); }
  };
}
