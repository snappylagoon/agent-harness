/** Fixed Source process binding. Canonical decisions remain inside the actual Source Worker. */
import { existsSync } from "node:fs";
import { join, relative } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { runSelfEditOwnedProcess, selfEditProcessIdentity } from "@agent-harness/sessions/selfedit/Process";
import type { SelfEditOperationReceipt } from "@agent-harness/sessions/selfedit/Process";
import { scriptBundleFiles } from "./Artifacts";
import type { SelfEditDriverExecution } from "./DriverRegistration";
import { sourceWorkerCustodySchema, sourceWorkerEnvelopeSchema, sourceWorkerFileReferenceSchema, sourceWorkerResultSchema, readSourceWorkerReference, readSourceWorkerOperation, sourceWorkerOwnedPath, verifySourceWorkerCustody } from "./SourceWorker";
import type { SourceWorkerEnvelope, SourceWorkerResult } from "./SourceWorker";
import { publishSwapFile, swapDigest } from "./SwapFiles";

type Reference = { path: string; digest: string };
const count = z.number().int().nonnegative().safe(), positive = count.positive(), id = z.string().min(1).max(2048);
const receiptSchema = z.strictObject({ jobId: id, attempt: positive, sessionId: id, operationId: id, jobName: id, processId: positive,
  creationTime: z.string().regex(/^[0-9]{1,24}$/), exitCode: z.number().int(), activeProcesses: z.literal(0), timedOut: z.boolean(), durationMs: count });
export const DriverSourceOutcome = { Returned: "returned", Refused: "refused", Cancelled: "cancelled" } as const;
const generationObservation = z.strictObject({ sourceGeneration: positive, deploymentGeneration: positive, attempt: positive });
export const driverSourceObservationSchema = z.strictObject({ nativeOwner: sourceWorkerCustodySchema.shape.lease.shape.owner,
  producerController: sourceWorkerCustodySchema.shape.controller, dispatch: generationObservation, sealed: generationObservation,
  roots: sourceWorkerCustodySchema.shape.roots, directories: sourceWorkerCustodySchema.shape.directories,
  configuration: sourceWorkerFileReferenceSchema, result: sourceWorkerFileReferenceSchema, nativeChild: sourceWorkerResultSchema.shape.process })
  .refine(value => { const attempts = value.sealed.attempt - value.dispatch.attempt, source = value.sealed.sourceGeneration - value.dispatch.sourceGeneration,
    deployment = value.sealed.deploymentGeneration - value.dispatch.deploymentGeneration;
    return attempts >= 0 && source === deployment && source >= attempts && source <= attempts + 1;
  });
export type DriverSourceObservation = z.infer<typeof driverSourceObservationSchema>;
export type DriverSourceCompletion = { readonly version: 2; readonly kind: "source_completion"; readonly receipt: SelfEditOperationReceipt;
  readonly references: { readonly manifest: Reference; readonly envelope: Reference; readonly config: Reference; readonly intent: Reference; readonly nativeReceipt: Reference } } &
  ({ readonly outcome: typeof DriverSourceOutcome.Returned; readonly result: SourceWorkerResult; readonly resultReference: Reference; readonly nativeObservation: DriverSourceObservation }
  | { readonly outcome: typeof DriverSourceOutcome.Refused | typeof DriverSourceOutcome.Cancelled });
const completionBase = z.strictObject({ version: z.literal(2), kind: z.literal("source_completion"), receipt: receiptSchema,
  references: z.strictObject({ manifest: sourceWorkerFileReferenceSchema, envelope: sourceWorkerFileReferenceSchema, config: sourceWorkerFileReferenceSchema,
    intent: sourceWorkerFileReferenceSchema, nativeReceipt: sourceWorkerFileReferenceSchema }) });
export const driverSourceCompletionSchema: z.ZodType<DriverSourceCompletion> = z.discriminatedUnion("outcome", [
  completionBase.extend({ outcome: z.literal(DriverSourceOutcome.Returned), result: sourceWorkerResultSchema, resultReference: sourceWorkerFileReferenceSchema, nativeObservation: driverSourceObservationSchema }).strict(),
  completionBase.extend({ outcome: z.enum([DriverSourceOutcome.Refused, DriverSourceOutcome.Cancelled]) }).strict(),
]);

/** A successful native exit is necessary, then the narrow Source result must match that exact child birth and job. */
export function driverSourceResult(input: unknown, envelope: Pick<SourceWorkerEnvelope, "jobId" | "startAttempt">, receipt: SelfEditOperationReceipt): SourceWorkerResult {
  try {
    receiptSchema.parse(receipt); const result = sourceWorkerResultSchema.parse(input);
    if (receipt.exitCode !== 0 || receipt.timedOut || receipt.jobId !== envelope.jobId || receipt.attempt !== envelope.startAttempt ||
      result.jobId !== envelope.jobId || result.attempt < envelope.startAttempt || result.process.pid !== receipt.processId || result.process.createdAt !== receipt.creationTime) throw new Error();
    return result;
  } catch { throw new Error("driver_source_result_unconfirmed"); }
}

/** Native registration must supply execution; a private envelope cannot choose another program or configuration. */
export async function runDriverSourceWorker(input: { execution: Pick<Extract<SelfEditDriverExecution, { kind: "self_edit" }>, "configuration" | "sourceWorker">; envelope: Reference;
  deadline: number; signal: AbortSignal }): Promise<{ reference: Reference; completion: DriverSourceCompletion }> {
  let stage: "input" | "custody" | "manifest" | "launch" | "stop" | "result" | "publish" = "input";
  try {
    const deadline = input.deadline, callerSignal = input.signal;
    const execution = z.object({ configuration: sourceWorkerFileReferenceSchema, sourceWorker: sourceWorkerFileReferenceSchema }).parse(input.execution);
    const reference = sourceWorkerFileReferenceSchema.parse(input.envelope);
    if (!Number.isSafeInteger(deadline) || deadline <= Date.now()) throw new Error();
    const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(Math.max(1, Math.min(210000, deadline - Date.now())))]);
    signal.throwIfAborted();
    const envelope = sourceWorkerEnvelopeSchema.parse(await readSourceWorkerReference(reference));
    if (!isDeepStrictEqual(envelope.launch.manifest, execution.sourceWorker) || envelope.config.digest !== execution.configuration.digest) throw new Error();
    const root = join(envelope.custody.roots.deploymentRoot, "jobs", envelope.jobId), sourceRoot = join(root, "source", String(envelope.startAttempt));
    for (const path of [reference.path, envelope.config.path, envelope.operation.directory, envelope.operation.intent.path, envelope.outputPath]) sourceWorkerOwnedPath(sourceRoot, path);
    const identity = selfEditProcessIdentity();
    if (identity.processId !== envelope.custody.controller.process.pid || identity.creationTime !== envelope.custody.controller.process.createdAt) throw new Error();
    stage = "custody";
    // Fresh native controller observation equals the actual caller birth. The Worker separately performs unconditional BEGIN before DB access.
    const native = await verifySourceWorkerCustody({ custody: envelope.custody, workingDirectory: root, signal });
    const intent = await readSourceWorkerOperation(envelope.operation.intent, envelope.operation.directory);
    if (intent.jobId !== envelope.jobId || intent.attempt !== envelope.startAttempt || !isDeepStrictEqual(intent.owner, identity) ||
      relative(join(sourceRoot, intent.operationId), envelope.operation.directory) !== "") throw new Error();
    const nativeReceipt = { path: join(envelope.operation.directory, `${intent.operationId}.json`), digest: "" };
    const completedPath = join(envelope.operation.directory, `${intent.operationId}.source.json`);
    if ([nativeReceipt.path, envelope.outputPath, completedPath].some(path => existsSync(path))) throw new Error();
    stage = "manifest";
    for (const file of [execution.sourceWorker, execution.configuration]) {
      await native.pin(file.path, signal); if (swapDigest(file.path) !== file.digest) throw new Error(); await readSourceWorkerReference(file);
    }
    const bundle = scriptBundleFiles(execution.sourceWorker.path);
    for (const file of [...bundle.files, reference, envelope.config, envelope.operation.intent]) {
      await native.pin(file.path, signal); if (swapDigest(file.path) !== file.digest) throw new Error();
    }
    const timeoutMs = Math.min(180000, deadline - Date.now()), systemRoot = process.env["SystemRoot"];
    if (timeoutMs < 1 || !systemRoot) throw new Error();
    signal.throwIfAborted(); native.assertLeaseSync(envelope.custody.lease);
    stage = "launch";
    const receipt = receiptSchema.parse(await runSelfEditOwnedProcess({ owner: identity, jobId: intent.jobId, attempt: intent.attempt, sessionId: intent.sessionId,
      operationId: intent.operationId, executable: bundle.manifest.runtime.program, arguments: ["--no-install", "--no-env-file", bundle.entryPath, "--envelope", reference.path, "--digest", reference.digest],
      cwd: envelope.operation.directory, environment: { SystemRoot: systemRoot }, timeoutMs, receiptPath: nativeReceipt.path, signal, receive: () => {} }));
    stage = "stop";
    // Source BEGIN legitimately advances resource generations. Adopt only the fresh actual native lease after the child has stopped.
    const after = await native.currentLease(AbortSignal.timeout(10000)); native.assertLeaseSync(after);
    await native.pin(nativeReceipt.path, AbortSignal.timeout(10000)); nativeReceipt.digest = swapDigest(nativeReceipt.path);
    if (!isDeepStrictEqual(await readSourceWorkerReference(nativeReceipt), receipt)) throw new Error();
    const references = { manifest: execution.sourceWorker, envelope: reference, config: envelope.config, intent: envelope.operation.intent, nativeReceipt };
    let completion: DriverSourceCompletion;
    if (receipt.timedOut || callerSignal.aborted) completion = { version: 2, kind: "source_completion", outcome: DriverSourceOutcome.Cancelled, receipt, references };
    else if (receipt.exitCode !== 0) completion = { version: 2, kind: "source_completion", outcome: DriverSourceOutcome.Refused, receipt, references };
    else {
      stage = "result"; const resultReference = { path: envelope.outputPath, digest: "" };
      await native.pin(resultReference.path, AbortSignal.timeout(10000)); resultReference.digest = swapDigest(resultReference.path);
      const result = driverSourceResult(await readSourceWorkerReference(resultReference), envelope, receipt);
      if (!isDeepStrictEqual(await native.queryJob(envelope.jobId, result.attempt, envelope.deploymentId, AbortSignal.timeout(10000)), after)) throw new Error();
      const observedRoots = await native.roots(AbortSignal.timeout(10000)), observedDirectories = await native.registeredDirectories(AbortSignal.timeout(10000));
      native.assertLeaseSync(after);
      if (!isDeepStrictEqual(observedRoots, envelope.custody.roots) || !isDeepStrictEqual(observedDirectories, envelope.custody.directories)) throw new Error();
      const nativeObservation = driverSourceObservationSchema.parse({ nativeOwner: after.owner, producerController: envelope.custody.controller,
        dispatch: { sourceGeneration: envelope.custody.lease.sourceGeneration, deploymentGeneration: envelope.custody.lease.generation, attempt: envelope.startAttempt },
        sealed: { sourceGeneration: after.sourceGeneration, deploymentGeneration: after.generation, attempt: result.attempt },
        roots: observedRoots, directories: observedDirectories, configuration: execution.configuration, result: resultReference, nativeChild: result.process });
      completion = { version: 2, kind: "source_completion", outcome: DriverSourceOutcome.Returned, receipt, references, result, resultReference, nativeObservation };
    }
    stage = "publish"; native.assertLeaseSync(after);
    completion = driverSourceCompletionSchema.parse(completion);
    publishSwapFile(completedPath, JSON.stringify(completion)); await native.pin(completedPath, AbortSignal.timeout(10000));
    const completed = { path: completedPath, digest: swapDigest(completedPath) };
    if (!isDeepStrictEqual(await readSourceWorkerReference(completed), completion)) throw new Error();
    native.assertLeaseSync(after); return { reference: completed, completion };
  } catch { throw new Error(`driver_source_${stage}_unconfirmed`); }
}
