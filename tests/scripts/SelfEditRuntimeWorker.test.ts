import { expect, test } from "bun:test";
import { runtimeWorkerEnvelopeSchema } from "../../scripts/selfedit/RuntimeWorker";
import { selfEditDeploymentId } from "@agent-harness/core";

const identity = { pid: 1234, createdAt: "123456789" }, ref = { path: "C:/disposable/metadata.json", digest: "a".repeat(64) };
const scope = { version: 1, jobId: "job", tenant: "default", deploymentId: selfEditDeploymentId("d".repeat(48)), config: ref,
  custody: { helper: { program: "C:/disposable/helper.exe", digest: ref.digest }, pipeName: "disposable",
    lease: { sourceGeneration: 1, generation: 1, owner: identity }, roots: { sourceRoot: "C:/disposable/source", deploymentRoot: "C:/disposable/deployment", sourceFileId: "a".repeat(48), deploymentFileId: "b".repeat(48) },
    directories: { sourceRoot: "C:/disposable/source", deploymentRoot: "C:/disposable/deployment", sourceDirectoryFileId: "c".repeat(48), deploymentDirectoryFileId: "d".repeat(48), deploymentId: selfEditDeploymentId("d".repeat(48)) },
    controller: { launchId: "controller", generation: 1, process: identity } }, operation: { directory: "C:/disposable/operation", intent: ref },
  engine: { launchId: "candidate", generation: 2, process: identity }, outputPath: "C:/disposable/result.json" };
const offer = { version: 1, clientTier: "desktop", connectionRef: "connection", generation: 2, process: identity, owner: identity, sourceGeneration: 1, leaseGeneration: 1,
  artifactDigest: "b".repeat(64), buildId: "build", context: { kind: "job", jobId: "job", attempt: 1, supervisorReceiptId: "receipt", sessionId: "session", cursor: 3, turnIds: ["turn"], approvalIds: [] } };

test.each(["read_job", "commit_runtime"] as const)("short runtime command %s has a closed private contract", kind => {
  const command = kind === "read_job" ? { ...scope, kind } : { ...scope, kind, journal: ref, offer };
  const parsed = runtimeWorkerEnvelopeSchema.parse(command);
  expect(parsed.kind).toBe(kind);
  expect(runtimeWorkerEnvelopeSchema.safeParse({ ...command, release: true }).success).toBe(false);
});

test.each(["missing_directories", "wrong_deployment"])("runtime directory contract refuses %s before storage", kind => {
  const command = { ...structuredClone(scope), kind: "read_job" };
  if (kind === "missing_directories") expect(runtimeWorkerEnvelopeSchema.safeParse({ ...command, custody: { ...command.custody, directories: undefined } }).success).toBe(false);
  else expect(runtimeWorkerEnvelopeSchema.safeParse({ ...command, deploymentId: "unregistered" }).success).toBe(false);
});
test.each(["bootstrap_ack", "api_fixture", "raw_caller", "unknown_custody", "missing_journal", "missing_engine_birth"])("runtime catch-up refuses %s before opening storage", failure => {
  const command: Record<string, unknown> = { ...structuredClone(scope), kind: "commit_runtime", journal: ref, offer: structuredClone(offer) };
  if (failure === "bootstrap_ack") command.offer = { ...offer, context: { kind: "bootstrap" } };
  if (failure === "api_fixture") command.offer = { ...offer, clientTier: "api_fixture" };
  if (failure === "raw_caller") command.caller = { id: "stronger", kind: "service" };
  if (failure === "unknown_custody") command.custody = { ...scope.custody, consumersStopped: true };
  if (failure === "missing_journal") delete command.journal;
  if (failure === "missing_engine_birth") command.engine = { launchId: "candidate", generation: 2 };
  expect(runtimeWorkerEnvelopeSchema.safeParse(command).success).toBe(false);
});
