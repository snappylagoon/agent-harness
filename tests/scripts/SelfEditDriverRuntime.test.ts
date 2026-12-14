import { expect, test } from "bun:test";
import { driverRuntimeSnapshot } from "../../scripts/selfedit/DriverRuntime";
import { runtimeWorkerEnvelopeSchema } from "../../scripts/selfedit/RuntimeWorker";
import { SelfEditPhase, selfEditDeploymentId } from "@agent-harness/core";

const process = { pid: 7, createdAt: "12345" }, deploymentId = selfEditDeploymentId("d".repeat(48));
const reference = { path: "C:/private/ref.json", digest: "a".repeat(64) };
const envelope = runtimeWorkerEnvelopeSchema.parse({ version: 1, kind: "read_job", jobId: "job", tenant: "tenant", deploymentId, config: reference,
  custody: { helper: { program: "C:/private/helper.exe", digest: reference.digest }, pipeName: "private", lease: { sourceGeneration: 1, generation: 1, owner: process },
    roots: { sourceRoot: "C:/private/source", deploymentRoot: "C:/private/deployment", sourceFileId: "a".repeat(48), deploymentFileId: "b".repeat(48) },
    directories: { sourceRoot: "C:/private/source", deploymentRoot: "C:/private/deployment", sourceDirectoryFileId: "c".repeat(48), deploymentDirectoryFileId: "d".repeat(48), deploymentId },
    controller: { launchId: "controller", generation: 1, process } }, operation: { directory: "C:/private/operation", intent: reference },
  engine: { launchId: "engine", generation: 2, process }, outputPath: "C:/private/result.json" });
const intent = { operationId: "operation", jobName: "Local\\selfedit-operation", jobId: "job", attempt: 2, sessionId: "session", owner: { processId: 7, creationTime: "12345" } };
const receipt = { jobId: "job", sessionId: "session", attempt: 2, operationId: intent.operationId, jobName: intent.jobName, processId: 11, creationTime: "5555", exitCode: 0, activeProcesses: 0 as const, timedOut: false, durationMs: 3 };
const result = { version: 1, kind: "job_read", job: { jobId: "job", sessionId: "session", tenant: "tenant", attempt: 2, revision: 12, leaseGeneration: 4, phase: SelfEditPhase.Requested, target: { deploymentId }, privateDomainField: "not a transport authority" },
  terminalUsage: { state: "unavailable", reason: "descendant_unsettled" }, process: { pid: receipt.processId, createdAt: receipt.creationTime } };

test("Driver Runtime completion retains an exact transport snapshot without treating the job payload as domain authority", () => {
  expect(driverRuntimeSnapshot(result, envelope, intent, receipt)).toEqual({ jobId: "job", sessionId: "session", tenant: "tenant", attempt: 2, revision: 12, leaseGeneration: 4, phase: SelfEditPhase.Requested, target: { deploymentId } });
});

test.each(["birth", "pid", "kind", "tenant", "deployment", "job", "session", "prior_attempt", "revision", "receipt_operation", "receipt_session", "exit", "timeout", "missing_result"])("Driver Runtime refuses %s before completion publication", failure => {
  const value = structuredClone(result), stopped = { ...receipt };
  if (failure === "birth") value.process.createdAt = "999";
  if (failure === "pid") value.process.pid++;
  if (failure === "kind") value.kind = "runtime_committed";
  if (failure === "tenant") value.job.tenant = "another";
  if (failure === "deployment") value.job.target.deploymentId = selfEditDeploymentId("c".repeat(48));
  if (failure === "job") value.job.jobId = "another";
  if (failure === "session") value.job.sessionId = "another";
  if (failure === "prior_attempt") value.job.attempt--;
  if (failure === "revision") value.job.revision = -1;
  if (failure === "receipt_operation") stopped.operationId = "another";
  if (failure === "receipt_session") stopped.sessionId = "another";
  if (failure === "exit") stopped.exitCode = 1;
  if (failure === "timeout") stopped.timedOut = true;
  expect(() => driverRuntimeSnapshot(failure === "missing_result" ? null : value, envelope, intent, stopped)).toThrow("driver_runtime_result_unconfirmed");
});
