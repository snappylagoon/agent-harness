/** Fixed private metadata construction; installation supplies scope/custody, never a request-selected closure. */
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { trustedSecretFiles } from "@agent-harness/sessions/selfedit";
import { selfEditProcessIdentity } from "@agent-harness/sessions/selfedit/Process";
import { runtimeWorkerEnvelopeSchema } from "./RuntimeWorker";
import type { RuntimeWorkerEnvelope } from "./RuntimeWorker";
import type { DriverReadRequest } from "./Driver";
import { sourceWorkerCustodySchema, sourceWorkerFileReferenceSchema, sourceWorkerOperationIntentSchema, sourceWorkerConfigSchema,
  readSourceWorkerReference, sourceWorkerHostOptions, sourceWorkerOwnedPath, verifySourceWorkerCustody } from "./SourceWorker";
import { placeSwapArtifact, publishSwapFile, swapDigest } from "./SwapFiles";

type Reference = z.infer<typeof sourceWorkerFileReferenceSchema>;
type Custody = z.infer<typeof sourceWorkerCustodySchema>;
type Engine = RuntimeWorkerEnvelope["engine"];
const Stage = { Input: "input", Context: "context", Identity: "identity", Custody: "custody", Membership: "membership", Config: "config", Operation: "operation", Publish: "publish" } as const;
export class DriverReadEnvelopeRefused extends Error {
  constructor(readonly stage: (typeof Stage)[keyof typeof Stage]) { super("driver_read_envelope_unconfirmed"); }
}

/** No Host/storage opens here. Actual controller membership precedes even operation-intent creation. */
export function createDriverReadEnvelope(input: { configuration: Reference; tenant: string; deploymentId: string; workingDirectory: string;
  context(signal: AbortSignal): Promise<{ custody: Custody; engine: Engine }> }): (jobId: string, signal: AbortSignal, request: DriverReadRequest) => Promise<Reference> {
  const configuration = sourceWorkerFileReferenceSchema.parse(input.configuration), context = input.context;
  const fixed = { tenant: runtimeWorkerEnvelopeSchema.options[0].shape.tenant.parse(input.tenant),
    deploymentId: runtimeWorkerEnvelopeSchema.options[0].shape.deploymentId.parse(input.deploymentId), workingDirectory: input.workingDirectory };
  return async (jobId, signal, request) => {
    let stage: (typeof Stage)[keyof typeof Stage] = Stage.Input;
    try {
      jobId = runtimeWorkerEnvelopeSchema.options[0].shape.jobId.parse(jobId);
      request = sourceWorkerOperationIntentSchema.pick({ sessionId: true, attempt: true }).parse(request);
      signal.throwIfAborted();
      stage = Stage.Context;
      const observed = await context(signal), custody = sourceWorkerCustodySchema.parse(observed.custody);
      const engine = runtimeWorkerEnvelopeSchema.options[0].shape.engine.parse(observed.engine);
      if (custody.directories.deploymentId !== fixed.deploymentId) throw new Error();
      stage = Stage.Identity; const identity = selfEditProcessIdentity();
      if (identity.processId !== custody.controller.process.pid || identity.creationTime !== custody.controller.process.createdAt) throw new Error();
      stage = Stage.Custody; const native = await verifySourceWorkerCustody({ custody, workingDirectory: fixed.workingDirectory, signal });
      stage = Stage.Membership;
      await native.driverEndpoint(engine.launchId, engine, signal);
      // Capture/pin the fixed registered bytes before creating any per-request metadata. No inherited config source.
      stage = Stage.Config; sourceWorkerOwnedPath(custody.roots.deploymentRoot, configuration.path);
      await native.pin(configuration.path, signal);
      const config = sourceWorkerConfigSchema.parse(await readSourceWorkerReference(configuration));
      sourceWorkerHostOptions(config, { tenant: fixed.tenant, custody });
      signal.throwIfAborted();
      stage = Stage.Operation; const operationId = randomUUID(), directory = join(custody.roots.deploymentRoot, "jobs", jobId, "source", String(request.attempt), operationId);
      sourceWorkerOwnedPath(custody.roots.deploymentRoot, directory);
      mkdirSync(directory, { recursive: true, mode: 0o700 }); await trustedSecretFiles.restrictDirectory(directory);
      const intent = sourceWorkerOperationIntentSchema.parse({ operationId, jobName: `Local\\selfedit-${operationId}`, jobId,
        sessionId: request.sessionId, attempt: request.attempt, owner: identity });
      const intentPath = join(directory, `${operationId}.intent.json`), configPath = join(directory, "config.json"), envelopePath = join(directory, "read.json");
      publishSwapFile(intentPath, JSON.stringify(intent));
      placeSwapArtifact(configuration.path, configPath, configuration.digest);
      const envelope = runtimeWorkerEnvelopeSchema.parse({ version: 1, kind: "read_job", jobId, tenant: fixed.tenant, deploymentId: fixed.deploymentId,
        config: { path: configPath, digest: configuration.digest }, custody, engine,
        operation: { directory, intent: { path: intentPath, digest: swapDigest(intentPath) } }, outputPath: join(directory, "result.json") });
      stage = Stage.Publish; signal.throwIfAborted(); await native.assert(signal);
      publishSwapFile(envelopePath, JSON.stringify(envelope));
      return { path: envelopePath, digest: swapDigest(envelopePath) };
    } catch { throw new DriverReadEnvelopeRefused(stage); }
  };
}
