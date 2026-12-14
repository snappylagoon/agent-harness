/** Structural transport metadata only. This fixture carries no native stop, ACK or release authority. */
import type { SelfEditJob } from "@agent-harness/core";
import type { DriverCanonicalRead } from "../../../scripts/selfedit/Driver";
import { driverRuntimeCompletionSchema } from "../../../scripts/selfedit/DriverRuntime";

export function driverReadFixture(job: SelfEditJob): DriverCanonicalRead {
  const reference = { path: "C:/private/manifest.json", digest: "a".repeat(64) }, process = { pid: 7, createdAt: "12345" };
  return { job, reference, terminalUsage: { state: "unavailable", reason: "descendant_unsettled" },
    completion: driverRuntimeCompletionSchema.parse({ version: 1, kind: "job_read", snapshot: { jobId: job.jobId, sessionId: job.sessionId, tenant: job.tenant, attempt: job.attempt,
      revision: job.revision, leaseGeneration: job.leaseGeneration, phase: job.phase, target: { deploymentId: job.target.deploymentId } }, process,
      operation: { jobId: job.jobId, sessionId: job.sessionId, attempt: job.attempt, operationId: "operation", jobName: "Local\\selfedit-operation", processId: process.pid,
        creationTime: process.createdAt, exitCode: 0, activeProcesses: 0, timedOut: false, durationMs: 1 },
      references: { manifest: reference, envelope: reference, intent: reference, nativeReceipt: reference, result: reference } }) };
}
