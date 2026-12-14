/** Aggregate stop binding. A canonical/ledger snapshot never substitutes for the existing native data fence. */
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { SelfEditPhase as P } from "@agent-harness/core";
import { trustedSecretFiles } from "@agent-harness/sessions/selfedit";
import { NativeManagedOwner } from "./ManagedOwner";
import { NativePromotionFence } from "./Lock";
import { ManagedDataFence } from "./ManagedDataFence";
import type { ManagedSourceOperation } from "./ManagedDataFence";
import { driverJobFence } from "./Driver";
import type { DriverCanonicalRead, SelfEditDriverPorts } from "./Driver";
import { driverRuntimeCompletionSchema } from "./DriverRuntime";
import { runtimeWorkerEnvelopeSchema, runtimeWorkerResultSchema } from "./RuntimeWorker";
import { sourceWorkerCustodySchema, sourceWorkerFileReferenceSchema, readSourceWorkerReference, readSourceWorkerOperation, sourceWorkerOwnedPath } from "./SourceWorker";
import { supervisorRequestSchema } from "./SupervisorContract";
import type { SupervisorRequest } from "./SupervisorContract";
import { SwapFacts, swapDigest } from "./SwapFiles";

type Reference = z.infer<typeof sourceWorkerFileReferenceSchema>;
const fenceSchema = driverRuntimeCompletionSchema.shape.snapshot.omit({ phase: true, target: true })
  .extend({ deploymentId: runtimeWorkerEnvelopeSchema.options[0].shape.deploymentId }).strict();
export const driverStoppedScopeSchema = z.strictObject({ fence: fenceSchema, runtime: sourceWorkerFileReferenceSchema, sourceIntent: sourceWorkerFileReferenceSchema,
  controller: sourceWorkerCustodySchema.shape.controller, lease: sourceWorkerCustodySchema.shape.lease });
export type DriverStopContext = { native: NativeManagedOwner; fence: NativePromotionFence; source: ManagedSourceOperation; sourceIntent: Reference; request: SupervisorRequest };

/** Context comes from the existing supervisor/recovery owner, not a stopped boolean or a public request. */
export function bindDriverStopped(input: { context(read: DriverCanonicalRead, signal: AbortSignal): Promise<DriverStopContext> }): SelfEditDriverPorts["assertStopped"] {
  const context = input.context;
  return async (inputRead, signal) => {
    try {
      const read = structuredClone(inputRead), job = read.job;
      if (job.phase !== P.Completed && job.phase !== P.RolledBack && job.phase !== P.Cancelled) throw new Error();
      signal.throwIfAborted();
      const completion = driverRuntimeCompletionSchema.parse(await readSourceWorkerReference(read.reference));
      if (!isDeepStrictEqual(completion, read.completion)) throw new Error();
      const result = runtimeWorkerResultSchema.parse(await readSourceWorkerReference(completion.references.result, 1024 * 1024));
      const receipt = driverRuntimeCompletionSchema.shape.operation.parse(await readSourceWorkerReference(completion.references.nativeReceipt));
      if (!isDeepStrictEqual(receipt, completion.operation) || !isDeepStrictEqual(result.process, completion.process) ||
        result.process.pid !== receipt.processId || result.process.createdAt !== receipt.creationTime ||
        !isDeepStrictEqual(result.job, job) || !isDeepStrictEqual(result.terminalUsage, read.terminalUsage)) throw new Error();
      const envelope = runtimeWorkerEnvelopeSchema.parse(await readSourceWorkerReference(completion.references.envelope));
      const currentIntent = await readSourceWorkerOperation(envelope.operation.intent, envelope.operation.directory);
      if (!isDeepStrictEqual(completion.references.intent, envelope.operation.intent) || envelope.jobId !== job.jobId || envelope.tenant !== job.tenant ||
        envelope.deploymentId !== job.target.deploymentId || currentIntent.jobId !== job.jobId || currentIntent.sessionId !== job.sessionId ||
        currentIntent.attempt > job.attempt || receipt.operationId !== currentIntent.operationId || receipt.jobName !== currentIntent.jobName ||
        receipt.jobId !== job.jobId || receipt.sessionId !== job.sessionId || receipt.attempt !== currentIntent.attempt) throw new Error();
      const acquired = await context(structuredClone(read), signal);
      if (!(acquired.native instanceof NativeManagedOwner) || !(acquired.fence instanceof NativePromotionFence)) throw new Error();
      const source = structuredClone(acquired.source), request = supervisorRequestSchema.parse(acquired.request);
      const sourceIntent = sourceWorkerFileReferenceSchema.parse(acquired.sourceIntent);
      if (!isDeepStrictEqual(await readSourceWorkerOperation(sourceIntent, source.directory), source.intent) || source.intent.sessionId !== job.sessionId ||
        request.jobId !== job.jobId || request.attempt !== job.attempt || request.deploymentId !== job.target.deploymentId ||
        request.leaseGeneration !== acquired.fence.receipt.generation || request.deadline > Date.parse(job.deadline) ||
        !isDeepStrictEqual(acquired.native.receipt, envelope.custody.lease)) throw new Error();
      await acquired.native.assert(signal);
      if (!isDeepStrictEqual(await acquired.native.roots(signal), envelope.custody.roots) ||
        !isDeepStrictEqual(await acquired.native.registeredDirectories(signal), envelope.custody.directories)) throw new Error();
      const data = new ManagedDataFence(acquired.native, acquired.fence, envelope.custody.controller, source);
      await data.assert(request); signal.throwIfAborted();
      // Re-reading an unchanged canonical revision launches a different recorded Runtime operation.
      // Keep that operation's immutable stop fact separate, so release/publication never reuse another reader's barrier.
      const fence = driverJobFence(job), root = join(envelope.custody.roots.deploymentRoot, "jobs", job.jobId, "driver", String(job.attempt), currentIntent.operationId);
      sourceWorkerOwnedPath(envelope.custody.roots.deploymentRoot, root);
      mkdirSync(root, { recursive: true, mode: 0o700 }); await trustedSecretFiles.restrictDirectory(root);
      // Repeat the actual all-intent/controller fence after ACL helper settlement and immediately before the fact.
      await data.assert(request); signal.throwIfAborted();
      const scope = { fence, runtime: read.reference, sourceIntent, controller: envelope.custody.controller, lease: envelope.custody.lease };
      const facts = new SwapFacts(root, createHash("sha256").update(JSON.stringify(scope)).digest("hex"), () => acquired.native.assertLeaseSync(envelope.custody.lease));
      facts.write("consumer_stop", "result", scope, driverStoppedScopeSchema);
      const path = join(root, "consumer_stop.result.json");
      await acquired.native.pin(path, signal); signal.throwIfAborted();
      return { fence, runtime: read.reference, evidence: { path, digest: swapDigest(path) } };
    } catch { throw new Error("driver_consumers_stop_unconfirmed"); }
  };
}
