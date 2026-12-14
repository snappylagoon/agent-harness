/** Production Source effect binding; construction callbacks supply private metadata and canonical reads, never grants. */
import { isDeepStrictEqual } from "node:util";
import { isAbsolute, join, relative, resolve } from "node:path";
import { selfEditCallerOf, SelfEditParentPolicyState, SelfEditPhase } from "@agent-harness/core";
import type { SelfEditJob } from "@agent-harness/core";
import { selfEditDriverExecutionSchema, SelfEditDriverExecutionKind } from "./DriverRegistration";
import type { SelfEditDriverExecution } from "./DriverRegistration";
import { sourceWorkerEnvelopeSchema, sourceWorkerFileReferenceSchema, readSourceWorkerOperation, readSourceWorkerReference, sourceWorkerConfigSchema } from "./SourceWorker";
import type { SourceWorkerEnvelope } from "./SourceWorker";
import type { SelfEditOperationIntent } from "@agent-harness/sessions/selfedit/Process";
import { driverJobFence } from "./Driver";
import type { SelfEditDriverPorts, DriverCanonicalRead } from "./Driver";
import { runDriverSourceWorker, DriverSourceOutcome } from "./DriverSource";

type Execution = Extract<SelfEditDriverExecution, { kind: "self_edit" }>;
type Reference = { path: string; digest: string };
export function assertDriverSourceScope(job: SelfEditJob, envelope: SourceWorkerEnvelope, intent: SelfEditOperationIntent, execution: Execution, registeredPolicy: Reference): void {
  selfEditCallerOf(job);
  // The Worker reads only a private per-job copy that must carry the registered policy digest and live below this job's root.
  const jobRoot = resolve(join(envelope.custody.roots.deploymentRoot, "jobs", envelope.jobId)), rel = isAbsolute(envelope.policy.path) ? relative(jobRoot, resolve(envelope.policy.path)) : "..";
  if (envelope.policy.digest !== registeredPolicy.digest || !rel || rel.startsWith("..") || isAbsolute(rel)) throw new Error("driver_source_scope_unconfirmed");
  if (envelope.jobId !== job.jobId || envelope.startAttempt !== job.attempt || envelope.tenant !== job.tenant || envelope.deploymentId !== job.target.deploymentId ||
    intent.jobId !== job.jobId || intent.attempt !== job.attempt || intent.sessionId !== job.sessionId ||
    intent.owner.processId !== envelope.custody.controller.process.pid || intent.owner.creationTime !== envelope.custody.controller.process.createdAt ||
    envelope.config.digest !== execution.configuration.digest || !isDeepStrictEqual(envelope.launch.manifest, execution.sourceWorker) ||
    !(Date.now() < Date.parse(job.deadline))) throw new Error("driver_source_scope_unconfirmed");
  if (envelope.mode.kind === "initial" ? job.phase !== SelfEditPhase.Requested || job.parentPolicy.state !== SelfEditParentPolicyState.Uncaptured
    : job.parentPolicy.state !== SelfEditParentPolicyState.Captured) throw new Error("driver_source_policy_unconfirmed");
}

/** Fixed registered Source references only. The caller cannot supply a different runtime or approval callback per job. */
export function bindDriverSourcePort(input: { execution: SelfEditDriverExecution;
  envelope(read: DriverCanonicalRead, signal: AbortSignal): Promise<Reference>;
  readCanonical: SelfEditDriverPorts["readCanonical"] }): SelfEditDriverPorts["source"] {
  const execution = selfEditDriverExecutionSchema.parse(input.execution);
  const { envelope: makeEnvelope, readCanonical } = input;
  if (execution.kind !== SelfEditDriverExecutionKind.SelfEdit) throw new Error("self_edit_driver_execution_disabled");
  return async (read, signal) => {
    try {
      read = structuredClone(read); signal.throwIfAborted();
      const reference = sourceWorkerFileReferenceSchema.parse(await makeEnvelope(structuredClone(read), signal));
      const envelope = sourceWorkerEnvelopeSchema.parse(await readSourceWorkerReference(reference));
      const intent = await readSourceWorkerOperation(envelope.operation.intent, envelope.operation.directory);
      const registered = sourceWorkerConfigSchema.parse(await readSourceWorkerReference(execution.configuration)).source.policy;
      assertDriverSourceScope(read.job, envelope, intent, execution, registered);
      // Envelope construction may await filesystem/native helpers. Reread before dispatch, then Source repeats its own canonical CAS/policy checks.
      const current = await readCanonical(read.job.jobId, signal, { sessionId: read.job.sessionId, attempt: read.job.attempt }); signal.throwIfAborted();
      if (!isDeepStrictEqual(current.job, read.job)) throw new Error();
      const completed = await runDriverSourceWorker({ execution, envelope: reference, deadline: Date.parse(read.job.deadline), signal });
      if (completed.completion.outcome === DriverSourceOutcome.Refused) throw new Error();
      return { fence: driverJobFence(read.job), evidence: completed.reference,
        outcome: completed.completion.outcome === DriverSourceOutcome.Cancelled ? "cancelled" : "settled" };
    } catch { throw new Error("driver_source_port_unconfirmed"); }
  };
}
