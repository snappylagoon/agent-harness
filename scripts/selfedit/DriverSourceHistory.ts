/** Read-only Source recovery provenance. A historical sealed generation is never adopted as a live lease. */
import { isDeepStrictEqual } from "node:util";
import { join, relative } from "node:path";
import { z } from "zod";
import { selfEditJobSchema } from "@agent-harness/core";
import type { SelfEditJob } from "@agent-harness/core";
import { observeSelfEditOperation, selfEditProcessIdentity } from "@agent-harness/sessions/selfedit/Process";
import { driverSourceCompletionSchema, driverSourceResult, DriverSourceOutcome } from "./DriverSource";
import type { DriverSourceCompletion } from "./DriverSource";
import type { SelfEditDriverExecution } from "./DriverRegistration";
import { sourceWorkerEnvelopeSchema, sourceWorkerCustodySchema, sourceWorkerFileReferenceSchema, readSourceWorkerReference,
  readSourceWorkerOperation, sourceWorkerOwnedPath, verifySourceWorkerCustody } from "./SourceWorker";
import { scriptBundleFiles } from "./Artifacts";

type Reference = z.infer<typeof sourceWorkerFileReferenceSchema>;
type Custody = z.infer<typeof sourceWorkerCustodySchema>;
type GenerationObservation = { readonly sourceGeneration: number; readonly deploymentGeneration: number };
export const DriverSourceHistoryKind = { Returned: "returned", Stopped: "stopped" } as const;
export type DriverSourceHistory = { readonly currentGeneration: GenerationObservation } & (
  | { readonly kind: typeof DriverSourceHistoryKind.Returned; readonly completion: Extract<DriverSourceCompletion, { outcome: "returned" }>;
      readonly historicalGeneration: GenerationObservation }
  | { readonly kind: typeof DriverSourceHistoryKind.Stopped; readonly completion: Exclude<DriverSourceCompletion, { outcome: "returned" }> });
const Stage = { Input: "input", Identity: "identity", Custody: "custody", Completion: "completion", Envelope: "envelope", Roots: "roots", Directories: "directories", Intent: "intent", Receipt: "receipt", Closure: "closure", Controller: "controller", Result: "result", Seal: "seal", Current: "current" } as const;
export class DriverSourceHistoryRefused extends Error {
  constructor(readonly stage: (typeof Stage)[keyof typeof Stage]) { super("driver_source_history_unconfirmed"); }
}

/** Fixed registered execution and fresh current custody are supplied by the actual surviving controller owner. */
export async function readDriverSourceHistory(input: { execution: Pick<Extract<SelfEditDriverExecution, { kind: "self_edit" }>, "configuration" | "sourceWorker">;
  expectedJob: SelfEditJob; completion: Reference; custody: Custody; workingDirectory: string; signal: AbortSignal }): Promise<DriverSourceHistory> {
  let stage: (typeof Stage)[keyof typeof Stage] = Stage.Input;
  try {
    const execution = z.strictObject({ configuration: sourceWorkerFileReferenceSchema, sourceWorker: sourceWorkerFileReferenceSchema }).parse(input.execution);
    const job = selfEditJobSchema.parse(input.expectedJob), reference = sourceWorkerFileReferenceSchema.parse(input.completion), custody = sourceWorkerCustodySchema.parse(input.custody);
    sourceWorkerEnvelopeSchema.shape.jobId.parse(job.jobId);
    const workingDirectory = input.workingDirectory, signal = input.signal;
    signal.throwIfAborted();
    stage = Stage.Identity; const identity = selfEditProcessIdentity();
    if (identity.processId !== custody.controller.process.pid || identity.creationTime !== custody.controller.process.createdAt || job.target.deploymentId !== custody.directories.deploymentId) throw new Error();
    stage = Stage.Custody; const current = await verifySourceWorkerCustody({ custody, workingDirectory, signal });
    const sourceRoot = join(custody.roots.deploymentRoot, "jobs", job.jobId, "source"); sourceWorkerOwnedPath(sourceRoot, reference.path);
    stage = Stage.Completion; const completion = driverSourceCompletionSchema.parse(await readSourceWorkerReference(reference));
    if (!isDeepStrictEqual(completion.references.manifest, execution.sourceWorker) || completion.references.config.digest !== execution.configuration.digest) throw new Error();
    stage = Stage.Envelope; const envelope = sourceWorkerEnvelopeSchema.parse(await readSourceWorkerReference(completion.references.envelope));
    if (envelope.jobId !== job.jobId || envelope.tenant !== job.tenant || envelope.deploymentId !== job.target.deploymentId || envelope.startAttempt > job.attempt ||
      !isDeepStrictEqual(envelope.launch.manifest, execution.sourceWorker) || !isDeepStrictEqual(envelope.config, completion.references.config) ||
      !isDeepStrictEqual(envelope.operation.intent, completion.references.intent) || !isDeepStrictEqual(envelope.custody.helper, custody.helper) ||
      envelope.custody.pipeName !== custody.pipeName || !isDeepStrictEqual(envelope.custody.lease.owner, custody.lease.owner)) throw new Error();
    stage = Stage.Roots; if (!isDeepStrictEqual(envelope.custody.roots, custody.roots)) throw new Error();
    stage = Stage.Directories; if (!isDeepStrictEqual(envelope.custody.directories, custody.directories)) throw new Error();
    for (const path of [completion.references.envelope.path, completion.references.config.path, completion.references.intent.path, completion.references.nativeReceipt.path, envelope.operation.directory]) sourceWorkerOwnedPath(sourceRoot, path);
    stage = Stage.Intent; const intent = await readSourceWorkerOperation(envelope.operation.intent, envelope.operation.directory);
    if (intent.jobId !== job.jobId || intent.sessionId !== job.sessionId || intent.attempt !== envelope.startAttempt ||
      relative(join(sourceRoot, String(intent.attempt), intent.operationId), envelope.operation.directory) !== "" ||
      intent.owner.processId !== envelope.custody.controller.process.pid || intent.owner.creationTime !== envelope.custody.controller.process.createdAt ||
      relative(join(envelope.operation.directory, `${intent.operationId}.source.json`), reference.path) !== "" ||
      relative(join(envelope.operation.directory, `${intent.operationId}.json`), completion.references.nativeReceipt.path) !== "") throw new Error();
    stage = Stage.Receipt; const receipt = completion.receipt;
    if (!isDeepStrictEqual(await readSourceWorkerReference(completion.references.nativeReceipt), receipt) || receipt.jobId !== job.jobId || receipt.sessionId !== job.sessionId ||
      receipt.attempt !== intent.attempt || receipt.operationId !== intent.operationId || receipt.jobName !== intent.jobName ||
      observeSelfEditOperation(intent, envelope.operation.directory).state !== "stopped") throw new Error();
    stage = Stage.Closure; await readSourceWorkerReference(execution.configuration);
    await readSourceWorkerReference(execution.sourceWorker); scriptBundleFiles(execution.sourceWorker.path);
    stage = Stage.Controller; if (!isDeepStrictEqual(envelope.custody.controller, custody.controller)) {
      const previous = await current.observeController(envelope.custody.controller.launchId, signal);
      if (previous.kind !== "stopped" || previous.generation !== envelope.custody.controller.generation || !isDeepStrictEqual(previous.process, envelope.custody.controller.process)) throw new Error();
    }
    const currentGeneration = { sourceGeneration: custody.lease.sourceGeneration, deploymentGeneration: custody.lease.generation };
    if (completion.outcome !== DriverSourceOutcome.Returned) { await current.assert(signal); signal.throwIfAborted(); return { kind: DriverSourceHistoryKind.Stopped, completion, currentGeneration }; }
    stage = Stage.Result; sourceWorkerOwnedPath(sourceRoot, completion.resultReference.path);
    if (relative(envelope.outputPath, completion.resultReference.path) !== "") throw new Error();
    const result = driverSourceResult(await readSourceWorkerReference(completion.resultReference), envelope, receipt);
    if (!isDeepStrictEqual(result, completion.result) || result.attempt > job.attempt || result.revision > job.revision) throw new Error();
    // BEGIN_RESULT intentionally attests only the live namespace. Historical counters come only from the protected v2 producer fact.
    stage = Stage.Seal; const observation = completion.nativeObservation;
    if (!isDeepStrictEqual(observation.nativeOwner, custody.lease.owner) || !isDeepStrictEqual(observation.producerController, envelope.custody.controller) ||
      !isDeepStrictEqual(observation.roots, custody.roots) || !isDeepStrictEqual(observation.directories, custody.directories) ||
      !isDeepStrictEqual(observation.configuration, execution.configuration) || !isDeepStrictEqual(observation.result, completion.resultReference) ||
      !isDeepStrictEqual(observation.nativeChild, result.process) || observation.dispatch.attempt !== envelope.startAttempt || observation.sealed.attempt !== result.attempt ||
      observation.dispatch.sourceGeneration !== envelope.custody.lease.sourceGeneration || observation.dispatch.deploymentGeneration !== envelope.custody.lease.generation ||
      observation.sealed.sourceGeneration > custody.lease.sourceGeneration || observation.sealed.deploymentGeneration > custody.lease.generation) throw new Error();
    stage = Stage.Current; await current.assert(signal); if (!isDeepStrictEqual(await current.currentLease(signal), custody.lease)) throw new Error();
    signal.throwIfAborted();
    return { kind: DriverSourceHistoryKind.Returned, completion, currentGeneration,
      historicalGeneration: { sourceGeneration: observation.sealed.sourceGeneration, deploymentGeneration: observation.sealed.deploymentGeneration } };
  } catch { throw new DriverSourceHistoryRefused(stage); }
}
