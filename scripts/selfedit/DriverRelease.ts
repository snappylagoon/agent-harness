/** Fixed admission release. A terminal result or private stop payload alone never opens the engine. */
import { randomUUID, createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { SelfEditPhase as P } from "@agent-harness/core";
import { trustedSecretFiles } from "@agent-harness/sessions/selfedit";
import { managedDesktopOffer } from "@agent-harness/app/sidecar/Managed";
import { driverJobFence } from "./Driver";
import type { DriverCanonicalRead, SelfEditDriverPorts } from "./Driver";
import { bindDriverStopped, driverStoppedScopeSchema } from "./DriverStopped";
import type { DriverStopContext } from "./DriverStopped";
import type { NativeManagedOwner } from "./ManagedOwner";
import { runtimeWorkerEnvelopeSchema } from "./RuntimeWorker";
import { sourceWorkerFileReferenceSchema, readSourceWorkerReference, readSourceWorkerOperation, sourceWorkerOwnedPath } from "./SourceWorker";
import { SwapFacts, swapDigest } from "./SwapFiles";

const releaseScopeSchema = z.strictObject({ fence: driverStoppedScopeSchema.shape.fence, commit: sourceWorkerFileReferenceSchema,
  offer: z.unknown().transform(input => managedDesktopOffer(input as Parameters<typeof managedDesktopOffer>[0])),
  lease: driverStoppedScopeSchema.shape.lease });
export { releaseScopeSchema as driverReleaseScopeSchema };
const intentSchema = z.strictObject({ scope: releaseScopeSchema, commandId: z.string().uuid() });
export const DriverReleaseIntent = { Missing: "missing", Matching: "matching", Mismatched: "mismatched" } as const;
export const DriverReleaseDecision = { Dispatch: "dispatch", Confirmed: "confirmed", Unknown: "unknown" } as const;
/** Decision only; the binding obtains this observation from the actual native owner. */
export function driverReleaseDecision(intent: (typeof DriverReleaseIntent)[keyof typeof DriverReleaseIntent], observed: Awaited<ReturnType<NativeManagedOwner["observeDesktop"]>>): (typeof DriverReleaseDecision)[keyof typeof DriverReleaseDecision] {
  if (intent === DriverReleaseIntent.Matching && observed.phase === "open" && observed.releaseConfirmed) return DriverReleaseDecision.Confirmed;
  if (intent === DriverReleaseIntent.Missing && observed.phase === "probation" && !observed.acceptedUserWrites && !observed.releaseConfirmed) return DriverReleaseDecision.Dispatch;
  return DriverReleaseDecision.Unknown;
}

/** Native objects originate in the supervisor/recovery owner. No boolean permission callback or caller endpoint. */
export function bindDriverRelease(input: { configuration: { path: string; digest: string }; runtimeWorker: { path: string; digest: string };
  context(read: DriverCanonicalRead, signal: AbortSignal): Promise<DriverStopContext> }): SelfEditDriverPorts["release"] {
  const runtimeWorker = sourceWorkerFileReferenceSchema.parse(input.runtimeWorker), configuration = sourceWorkerFileReferenceSchema.parse(input.configuration), acquire = input.context;
  return async (inputRead, inputPlan, inputStopped, signal) => {
    try {
      const read = structuredClone(inputRead), plan = structuredClone(inputPlan), stopped = structuredClone(inputStopped), job = read.job;
      const fence = driverJobFence(job), offer = managedDesktopOffer(plan.offer);
      if (job.phase !== P.Completed && job.phase !== P.RolledBack || offer.clientTier !== "desktop" || offer.context.kind !== "job" ||
        offer.context.jobId !== job.jobId || offer.context.sessionId !== job.sessionId || offer.context.attempt !== job.attempt ||
        plan.committed.completion.kind !== "runtime_committed" || !isDeepStrictEqual(plan.committed.job, job) ||
        !isDeepStrictEqual(plan.committed.completion.references.manifest, runtimeWorker) ||
        !isDeepStrictEqual(read.completion.references.manifest, runtimeWorker) ||
        !isDeepStrictEqual(stopped.fence, fence) || !isDeepStrictEqual(stopped.runtime, read.reference)) throw new Error();
      signal.throwIfAborted();
      const acquired = await acquire(structuredClone(read), signal);
      const context = { native: acquired.native, fence: acquired.fence, source: structuredClone(acquired.source),
        sourceIntent: sourceWorkerFileReferenceSchema.parse(acquired.sourceIntent), request: structuredClone(acquired.request) };
      const assertStopped = bindDriverStopped({ context: async () => context });
      // Both private packet chains and actual all-consumer accounting are checked without opening storage.
      await assertStopped(plan.committed, signal);
      const verified = await assertStopped(read, signal);
      if (!isDeepStrictEqual(verified, stopped)) throw new Error();
      const envelope = runtimeWorkerEnvelopeSchema.parse(await readSourceWorkerReference(plan.committed.completion.references.envelope));
      const readEnvelope = runtimeWorkerEnvelopeSchema.parse(await readSourceWorkerReference(read.completion.references.envelope));
      if (envelope.kind !== "commit_runtime" || !isDeepStrictEqual(envelope.offer, offer) || envelope.engine.generation !== offer.generation ||
        !isDeepStrictEqual(envelope.engine.process, offer.process) || envelope.config.digest !== configuration.digest || readEnvelope.config.digest !== configuration.digest) throw new Error();
      const operation = await readSourceWorkerOperation(envelope.operation.intent, envelope.operation.directory);
      const native = context.native;
      await native.driverEndpoint(envelope.engine.launchId, envelope.engine, signal);
      await native.assertDesktopAck(offer, signal);
      if (!isDeepStrictEqual(await native.desktopOffer(signal), offer)) throw new Error();
      const scope = releaseScopeSchema.parse({ fence, commit: plan.committed.reference, offer, lease: envelope.custody.lease });
      const root = join(envelope.custody.roots.deploymentRoot, "jobs", job.jobId, "driver", "release", operation.operationId);
      sourceWorkerOwnedPath(envelope.custody.roots.deploymentRoot, root);
      mkdirSync(root, { recursive: true, mode: 0o700 }); await trustedSecretFiles.restrictDirectory(root);
      const facts = new SwapFacts(root, createHash("sha256").update(JSON.stringify(scope)).digest("hex"), () => native.assertLeaseSync(scope.lease));
      let intent = facts.read("admission_release", "intent", intentSchema);
      let observed = await native.observeDesktop(offer, signal);
      const decision = driverReleaseDecision(!intent ? DriverReleaseIntent.Missing : isDeepStrictEqual(intent.scope, scope) ? DriverReleaseIntent.Matching : DriverReleaseIntent.Mismatched, observed);
      if (decision === DriverReleaseDecision.Unknown) throw new Error();
      if (decision === DriverReleaseDecision.Dispatch) {
        intent = facts.write("admission_release", "intent", { scope, commandId: randomUUID() }, intentSchema);
        await assertStopped(read, signal); signal.throwIfAborted();
        await native.assertDesktopAck(offer, signal);
        const reply = await native.control(envelope.engine.launchId, { request_id: intent.commandId, receipt_id: offer.connectionRef,
          generation: offer.generation, deadline: Math.min(Date.parse(job.deadline), Date.now() + 10000), kind: "release" }, signal);
        if (!reply.ok || reply.kind !== "release") throw new Error();
        observed = await native.observeDesktop(offer, signal);
        if (driverReleaseDecision(DriverReleaseIntent.Matching, observed) !== DriverReleaseDecision.Confirmed) throw new Error();
      }
      signal.throwIfAborted(); await native.assert(signal);
      facts.write("admission_release", "result", scope, releaseScopeSchema);
      const path = join(root, "admission_release.result.json"); await native.pin(path, signal);
      return { kind: "released", fence, commit: plan.committed.reference, evidence: { path, digest: swapDigest(path) } };
    } catch { throw new Error("driver_admission_release_unconfirmed"); }
  };
}
