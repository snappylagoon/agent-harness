/** Fixed short Runtime launch. This receipt never releases admission or authorizes a job effect. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { SelfEditPhase } from "@agent-harness/core";
import { runSelfEditOwnedProcess, selfEditProcessIdentity } from "@agent-harness/sessions/selfedit/Process";
import type { SelfEditOperationIntent, SelfEditOperationReceipt } from "@agent-harness/sessions/selfedit/Process";
import { scriptBundleFiles } from "./Artifacts";
import { runtimeWorkerEnvelopeSchema } from "./RuntimeWorker";
import type { RuntimeWorkerEnvelope } from "./RuntimeWorker";
import { readSourceWorkerOperation, readSourceWorkerReference, sourceWorkerFileReferenceSchema, sourceWorkerOwnedPath, sourceWorkerProcessSchema, verifySourceWorkerCustody } from "./SourceWorker";
import { publishSwapFile, swapDigest } from "./SwapFiles";

const count = z.number().int().nonnegative().safe(), positive = count.positive(), id = z.string().min(1).max(128);
const jobScope = z.object({ jobId: id, sessionId: id, tenant: id, attempt: positive, revision: count, leaseGeneration: count,
  phase: z.enum(SelfEditPhase), target: z.object({ deploymentId: id }) });
const resultSchema = z.strictObject({ version: z.literal(1), kind: z.enum(["job_read", "runtime_committed"]),
  job: jobScope, terminalUsage: z.unknown(), process: sourceWorkerProcessSchema });
const receiptSchema = z.strictObject({ jobId: id, sessionId: id, attempt: positive, operationId: id, jobName: z.string().min(1).max(256),
  processId: positive, creationTime: z.string().regex(/^[0-9]{1,24}$/), exitCode: z.literal(0), activeProcesses: z.literal(0),
  timedOut: z.literal(false), durationMs: count });
export const driverRuntimeCompletionSchema = z.strictObject({ version: z.literal(1), kind: z.enum(["job_read", "runtime_committed"]),
  snapshot: jobScope, process: sourceWorkerProcessSchema, operation: receiptSchema,
  references: z.strictObject({ manifest: sourceWorkerFileReferenceSchema, envelope: sourceWorkerFileReferenceSchema,
    intent: sourceWorkerFileReferenceSchema, nativeReceipt: sourceWorkerFileReferenceSchema, result: sourceWorkerFileReferenceSchema }) });
export type DriverRuntimeCompletion = z.infer<typeof driverRuntimeCompletionSchema>;
const Stage = { Input: "input", Reference: "reference", Envelope: "envelope", Scope: "scope", Identity: "identity", Custody: "custody", Membership: "membership", Intent: "intent", Manifest: "manifest", Launch: "launch", Stop: "stop", Result: "result", Publish: "publish" } as const;

/** Checks transport provenance only. The opaque job/cost payload still requires its canonical domain owner. */
export function driverRuntimeSnapshot(value: unknown, envelope: RuntimeWorkerEnvelope, intent: SelfEditOperationIntent, receipt: SelfEditOperationReceipt): DriverRuntimeCompletion["snapshot"] {
  try {
    const result = resultSchema.parse(value), stopped = receiptSchema.parse(receipt), job = result.job;
    if (stopped.jobId !== envelope.jobId || stopped.sessionId !== intent.sessionId || stopped.attempt !== intent.attempt ||
      stopped.operationId !== intent.operationId || stopped.jobName !== intent.jobName ||
      result.process.pid !== stopped.processId || result.process.createdAt !== stopped.creationTime ||
      result.kind !== (envelope.kind === "read_job" ? "job_read" : "runtime_committed") ||
      job.jobId !== envelope.jobId || job.sessionId !== intent.sessionId || job.tenant !== envelope.tenant || job.target.deploymentId !== envelope.deploymentId ||
      (envelope.kind === "commit_runtime" ? job.attempt !== intent.attempt : job.attempt < intent.attempt)) throw new Error();
    return job;
  } catch { throw new Error("driver_runtime_result_unconfirmed"); }
}

/**
 * Transition: verified input -> actual launch -> native zero-tree receipt -> pinned result -> completion.
 * Any refusal stops progression. A missing receipt is unknown; no result file substitutes for native exit.
 * Installed registration must supply the trusted manifest reference; discovery hints cannot select it.
 */
export async function runDriverRuntimeWorker(input: { manifest: { path: string; digest: string }; envelope: { path: string; digest: string }; signal: AbortSignal }): Promise<{ reference: { path: string; digest: string }; completion: DriverRuntimeCompletion }> {
  let stage: (typeof Stage)[keyof typeof Stage] = Stage.Input;
  try {
    const manifest = sourceWorkerFileReferenceSchema.parse(input.manifest), reference = sourceWorkerFileReferenceSchema.parse(input.envelope);
    const signal = AbortSignal.any([input.signal, AbortSignal.timeout(60000)]);
    signal.throwIfAborted();
    stage = Stage.Reference;
    const rawEnvelope = await readSourceWorkerReference(reference);
    stage = Stage.Envelope;
    const envelope = runtimeWorkerEnvelopeSchema.parse(rawEnvelope);
    stage = Stage.Scope;
    const root = join(envelope.custody.roots.deploymentRoot, "jobs", envelope.jobId), operationRoot = join(root, "source");
    for (const path of [reference.path, envelope.config.path, envelope.operation.directory, envelope.operation.intent.path, envelope.outputPath]) sourceWorkerOwnedPath(operationRoot, path);
    stage = Stage.Identity;
    const identity = selfEditProcessIdentity();
    if (identity.processId !== envelope.custody.controller.process.pid || identity.creationTime !== envelope.custody.controller.process.createdAt) throw new Error();
    stage = Stage.Custody;
    const native = await verifySourceWorkerCustody({ custody: envelope.custody, workingDirectory: root, signal });
    // The verified reference is not membership: this separate native command proves the actual retained controller role.
    stage = Stage.Membership;
    await native.driverEndpoint(envelope.engine.launchId, envelope.engine, signal);
    stage = Stage.Intent;
    const intent = await readSourceWorkerOperation(envelope.operation.intent, envelope.operation.directory);
    if (intent.jobId !== envelope.jobId || !isDeepStrictEqual(intent.owner, identity)) throw new Error();
    const receiptPath = join(envelope.operation.directory, `${intent.operationId}.json`), completionPath = join(envelope.operation.directory, `${intent.operationId}.runtime.json`);
    if ([envelope.outputPath, receiptPath, completionPath].some(path => existsSync(path))) throw new Error();
    // Pin before measuring and recheck all measured files before launch. The fixed argv has no caller-supplied additions.
    stage = Stage.Manifest;
    await native.pin(manifest.path, signal);
    if (swapDigest(manifest.path) !== manifest.digest) throw new Error();
    await readSourceWorkerReference(manifest);
    const bundle = scriptBundleFiles(manifest.path);
    for (const file of [...bundle.files, reference, envelope.config, envelope.operation.intent]) {
      await native.pin(file.path, signal);
      if (swapDigest(file.path) !== file.digest) throw new Error();
    }
    const systemRoot = process.env["SystemRoot"];
    if (!systemRoot) throw new Error();
    native.assertLeaseSync(envelope.custody.lease); signal.throwIfAborted();
    stage = Stage.Launch;
    const receipt = await runSelfEditOwnedProcess({ owner: identity, jobId: envelope.jobId, attempt: intent.attempt, sessionId: intent.sessionId,
      operationId: intent.operationId, executable: bundle.manifest.runtime.program,
      arguments: ["--no-install", "--no-env-file", bundle.entryPath, "--envelope", reference.path, "--digest", reference.digest],
      cwd: envelope.operation.directory, environment: { SystemRoot: systemRoot }, timeoutMs: 40000, receiptPath, signal, receive: () => {} });
    stage = Stage.Stop;
    receiptSchema.parse(receipt); signal.throwIfAborted(); native.assertLeaseSync(envelope.custody.lease);
    stage = Stage.Result;
    const nativeReceipt = { path: receiptPath, digest: "" }, result = { path: envelope.outputPath, digest: "" };
    for (const file of [nativeReceipt, result]) { await native.pin(file.path, signal); file.digest = swapDigest(file.path); }
    if (!isDeepStrictEqual(await readSourceWorkerReference(nativeReceipt), receipt)) throw new Error();
    const snapshot = driverRuntimeSnapshot(await readSourceWorkerReference(result, 1024 * 1024), envelope, intent, receipt);
    native.assertLeaseSync(envelope.custody.lease); signal.throwIfAborted();
    const completion = driverRuntimeCompletionSchema.parse({ version: 1, kind: envelope.kind === "read_job" ? "job_read" : "runtime_committed", snapshot,
      process: { pid: receipt.processId, createdAt: receipt.creationTime }, operation: receipt,
      references: { manifest, envelope: reference, intent: envelope.operation.intent, nativeReceipt, result } });
    stage = Stage.Publish;
    publishSwapFile(completionPath, JSON.stringify(completion)); await native.pin(completionPath, signal);
    const completed = { path: completionPath, digest: swapDigest(completionPath) };
    if (!isDeepStrictEqual(await readSourceWorkerReference(completed), completion)) throw new Error();
    native.assertLeaseSync(envelope.custody.lease); signal.throwIfAborted();
    return { reference: completed, completion };
  } catch { throw new Error(`driver_runtime_${stage}_unconfirmed`); }
}
