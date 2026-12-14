/** Private final receipt. No new canonical lifecycle event or public cost fallback. */
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join, relative } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { SelfEditPhase as P } from "@agent-harness/core";
import { trustedSecretFiles } from "@agent-harness/sessions/selfedit";
import { driverJobFence } from "./Driver";
import type { DriverCanonicalRead, DriverTerminalPublication, SelfEditDriverPorts } from "./Driver";
import { driverRuntimeCompletionSchema } from "./DriverRuntime";
import { bindDriverStopped, driverStoppedScopeSchema } from "./DriverStopped";
import type { DriverStopContext } from "./DriverStopped";
import { driverReleaseScopeSchema } from "./DriverRelease";
import { runtimeTerminalUsageSchema, runtimeWorkerEnvelopeSchema, runtimeWorkerResultSchema } from "./RuntimeWorker";
import { sourceWorkerFileReferenceSchema, readSourceWorkerReference, readSourceWorkerOperation, sourceWorkerOwnedPath } from "./SourceWorker";
import { SwapFacts, swapDigest } from "./SwapFiles";

const stoppedSchema = z.strictObject({ fence: driverStoppedScopeSchema.shape.fence, runtime: sourceWorkerFileReferenceSchema, evidence: sourceWorkerFileReferenceSchema });
const admissionSchema = z.strictObject({ kind: z.literal("released"), fence: driverStoppedScopeSchema.shape.fence,
  commit: sourceWorkerFileReferenceSchema, evidence: sourceWorkerFileReferenceSchema });
export const driverTerminalPublicationSchema = z.strictObject({ fence: driverStoppedScopeSchema.shape.fence, phase: z.enum([P.Completed, P.RolledBack]),
  resultReceiptId: z.string().min(1).max(2048), terminalUsage: runtimeTerminalUsageSchema, runtime: sourceWorkerFileReferenceSchema,
  result: sourceWorkerFileReferenceSchema, stopped: stoppedSchema, admission: admissionSchema });

/** Structure and exact snapshot comparison only. Native admission/consumer checks remain in the binding below. */
export function driverPublicationSnapshot(input: DriverTerminalPublication, read: DriverCanonicalRead): z.infer<typeof driverTerminalPublicationSchema> {
  const value = driverTerminalPublicationSchema.parse(input), job = read.job;
  if (job.phase !== P.Completed && job.phase !== P.RolledBack || value.phase !== job.phase || value.resultReceiptId !== job.resultReceiptId ||
    !isDeepStrictEqual(value.fence, driverJobFence(job)) || !isDeepStrictEqual(value.terminalUsage, read.terminalUsage) ||
    !isDeepStrictEqual(value.runtime, read.reference) || !isDeepStrictEqual(value.result, read.completion.references.result) ||
    !isDeepStrictEqual(value.stopped.fence, value.fence) || !isDeepStrictEqual(value.stopped.runtime, value.runtime) ||
    !isDeepStrictEqual(value.admission.fence, value.fence)) throw new Error("driver_publication_snapshot_unconfirmed");
  return value;
}

/** Cancelled/unchanged admission remains closed until its measured prior-engine owner is supplied. */
export function bindDriverPublication(input: { configuration: { path: string; digest: string }; runtimeWorker: { path: string; digest: string };
  context(read: DriverCanonicalRead, signal: AbortSignal): Promise<DriverStopContext> }): SelfEditDriverPorts["publish"] {
  const configuration = sourceWorkerFileReferenceSchema.parse(input.configuration), runtimeWorker = sourceWorkerFileReferenceSchema.parse(input.runtimeWorker), acquire = input.context;
  return async (inputPublication, signal) => {
    try {
      const publication = driverTerminalPublicationSchema.parse(inputPublication); signal.throwIfAborted();
      const completion = driverRuntimeCompletionSchema.parse(await readSourceWorkerReference(publication.runtime));
      if (!isDeepStrictEqual(completion.references.manifest, runtimeWorker)) throw new Error();
      const result = runtimeWorkerResultSchema.parse(await readSourceWorkerReference(completion.references.result, 1024 * 1024));
      const read: DriverCanonicalRead = { job: result.job, terminalUsage: result.terminalUsage, completion, reference: publication.runtime };
      driverPublicationSnapshot(publication, read);
      const acquired = await acquire(structuredClone(read), signal);
      const context = { native: acquired.native, fence: acquired.fence, source: structuredClone(acquired.source), sourceIntent: sourceWorkerFileReferenceSchema.parse(acquired.sourceIntent), request: structuredClone(acquired.request) };
      const stopped = bindDriverStopped({ context: async () => context });
      if (!isDeepStrictEqual(await stopped(read, signal), publication.stopped)) throw new Error();
      const commit = driverRuntimeCompletionSchema.parse(await readSourceWorkerReference(publication.admission.commit));
      const commitResult = runtimeWorkerResultSchema.parse(await readSourceWorkerReference(commit.references.result, 1024 * 1024));
      if (commit.kind !== "runtime_committed" || !isDeepStrictEqual(commit.references.manifest, runtimeWorker) || !isDeepStrictEqual(commitResult.job, read.job)) throw new Error();
      await stopped({ job: commitResult.job, terminalUsage: commitResult.terminalUsage, completion: commit, reference: publication.admission.commit }, signal);
      const envelope = runtimeWorkerEnvelopeSchema.parse(await readSourceWorkerReference(commit.references.envelope));
      const currentEnvelope = runtimeWorkerEnvelopeSchema.parse(await readSourceWorkerReference(completion.references.envelope));
      if (envelope.kind !== "commit_runtime" || envelope.config.digest !== configuration.digest || currentEnvelope.config.digest !== configuration.digest) throw new Error();
      const operation = await readSourceWorkerOperation(envelope.operation.intent, envelope.operation.directory), native = context.native;
      const admissionScope = driverReleaseScopeSchema.parse({ fence: publication.fence, commit: publication.admission.commit, offer: envelope.offer, lease: envelope.custody.lease });
      const admissionRoot = join(envelope.custody.roots.deploymentRoot, "jobs", read.job.jobId, "driver", "release", operation.operationId);
      const admissionPath = join(admissionRoot, "admission_release.result.json");
      if (relative(admissionPath, publication.admission.evidence.path) !== "") throw new Error();
      await readSourceWorkerReference(publication.admission.evidence);
      const admissionFacts = new SwapFacts(admissionRoot, createHash("sha256").update(JSON.stringify(admissionScope)).digest("hex"), () => native.assertLeaseSync(admissionScope.lease));
      if (!isDeepStrictEqual(admissionFacts.read("admission_release", "result", driverReleaseScopeSchema), admissionScope)) throw new Error();
      await native.assertDesktopAck(envelope.offer, signal);
      if (!isDeepStrictEqual(await native.desktopOffer(signal), envelope.offer)) throw new Error();
      const admitted = await native.observeDesktop(envelope.offer, signal);
      if (admitted.phase !== "open" || !admitted.releaseConfirmed) throw new Error();
      const root = join(envelope.custody.roots.deploymentRoot, "jobs", read.job.jobId, "driver", "final", `${read.job.attempt}-${read.job.revision}`);
      sourceWorkerOwnedPath(envelope.custody.roots.deploymentRoot, root);
      mkdirSync(root, { recursive: true, mode: 0o700 }); await trustedSecretFiles.restrictDirectory(root);
      if (!isDeepStrictEqual(await stopped(read, signal), publication.stopped)) throw new Error();
      await native.assertDesktopAck(envelope.offer, signal);
      if (!isDeepStrictEqual(await native.desktopOffer(signal), envelope.offer)) throw new Error();
      const currentAdmission = await native.observeDesktop(envelope.offer, signal);
      if (currentAdmission.phase !== "open" || !currentAdmission.releaseConfirmed) throw new Error();
      signal.throwIfAborted();
      const facts = new SwapFacts(root, createHash("sha256").update(JSON.stringify(publication)).digest("hex"), () => native.assertLeaseSync(envelope.custody.lease));
      facts.write("terminal_publication", "result", publication, driverTerminalPublicationSchema);
      const path = join(root, "terminal_publication.result.json"); await native.pin(path, signal);
      return { path, digest: swapDigest(path) };
    } catch { throw new Error("driver_terminal_publication_unconfirmed"); }
  };
}
