/** Domain decoding follows, rather than substitutes for, the fixed launch/native stop/hash chain. */
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { SelfEditDriverExecution } from "./DriverRegistration";
import { runDriverRuntimeWorker } from "./DriverRuntime";
import type { DriverCanonicalRead, DriverReadRequest, SelfEditDriverPorts } from "./Driver";
import { runtimeWorkerEnvelopeSchema, runtimeWorkerResultSchema } from "./RuntimeWorker";
import { readSourceWorkerOperation, readSourceWorkerReference, sourceWorkerFileReferenceSchema, sourceWorkerOperationIntentSchema } from "./SourceWorker";

type Reference = { path: string; digest: string };
/** C's trusted constructor supplies a fixed-scope private envelope; it cannot substitute a per-request execution closure. */
export function bindDriverCanonicalRead(input: { execution: Pick<Extract<SelfEditDriverExecution, { kind: "self_edit" }>, "configuration" | "runtimeWorker">; scope: SelfEditDriverPorts["scope"];
  envelope(jobId: string, signal: AbortSignal, request: DriverReadRequest): Promise<Reference> }): SelfEditDriverPorts["readCanonical"] {
  const execution = z.object({ configuration: sourceWorkerFileReferenceSchema, runtimeWorker: sourceWorkerFileReferenceSchema }).parse(input.execution);
  const scope = structuredClone(input.scope), makeEnvelope = input.envelope;
  return async (jobId, signal, request): Promise<DriverCanonicalRead> => {
    try {
      jobId = runtimeWorkerEnvelopeSchema.options[0].shape.jobId.parse(jobId);
      request = sourceWorkerOperationIntentSchema.pick({ sessionId: true, attempt: true }).parse(request);
      signal.throwIfAborted(); const reference = sourceWorkerFileReferenceSchema.parse(await makeEnvelope(jobId, signal, { ...request }));
      const envelope = runtimeWorkerEnvelopeSchema.parse(await readSourceWorkerReference(reference));
      if (envelope.kind !== "read_job" || envelope.jobId !== jobId || envelope.tenant !== scope.tenant || envelope.deploymentId !== scope.deploymentId ||
        envelope.config.digest !== execution.configuration.digest) throw new Error();
      const intent = await readSourceWorkerOperation(envelope.operation.intent, envelope.operation.directory);
      if (intent.jobId !== jobId || intent.attempt !== request.attempt || intent.sessionId !== request.sessionId) throw new Error();
      const completed = await runDriverRuntimeWorker({ manifest: execution.runtimeWorker, envelope: reference, signal });
      const result = runtimeWorkerResultSchema.parse(await readSourceWorkerReference(completed.completion.references.result, 1024 * 1024));
      if (result.kind !== "job_read" || result.job.jobId !== jobId || result.job.attempt < request.attempt || result.job.sessionId !== request.sessionId || result.job.tenant !== scope.tenant || result.job.target.deploymentId !== scope.deploymentId ||
        !isDeepStrictEqual(result.process, completed.completion.process) || !isDeepStrictEqual(completed.completion.snapshot, {
          jobId: result.job.jobId, sessionId: result.job.sessionId, tenant: result.job.tenant, attempt: result.job.attempt, revision: result.job.revision,
          leaseGeneration: result.job.leaseGeneration, phase: result.job.phase, target: { deploymentId: result.job.target.deploymentId } })) throw new Error();
      signal.throwIfAborted();
      return { job: result.job, terminalUsage: result.terminalUsage, completion: completed.completion, reference: completed.reference };
    } catch { throw new Error("driver_canonical_read_unconfirmed"); }
  };
}
