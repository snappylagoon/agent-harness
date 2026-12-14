import { expect, test } from "bun:test";
import { assertDriverSourceScope, bindDriverSourcePort } from "../../scripts/selfedit/DriverSourcePort";
import { sourceWorkerEnvelopeSchema } from "../../scripts/selfedit/SourceWorker";
import { AiCallerKind, SelfEditParentPolicyState as PS, SelfEditPhase as P, selfEditDeploymentId } from "@agent-harness/core";
import type { SelfEditJob } from "@agent-harness/core";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { trustedSecretFiles } from "@agent-harness/sessions/selfedit";
import { swapDigest } from "../../scripts/selfedit/SwapFiles";
import { driverRuntimeCompletionSchema } from "../../scripts/selfedit/DriverRuntime";
import type { DriverCanonicalRead } from "../../scripts/selfedit/Driver";

const ref = { path: "C:/private/manifest.json", digest: "a".repeat(64) }, deploymentId = selfEditDeploymentId("d".repeat(48));
const process = { pid: 7, createdAt: "12345" };
const envelope = sourceWorkerEnvelopeSchema.parse({ version: 1, kind: "source_job", jobId: "job", startAttempt: 1, tenant: "tenant", deploymentId,
  config: ref, policy: { path: "C:/private/deployment/jobs/job/policy.json", digest: ref.digest }, launch: { manifest: ref }, mode: { kind: "initial" }, outputPath: "C:/private/result.json",
  custody: { helper: { program: "C:/private/helper.exe", digest: ref.digest }, pipeName: "private", lease: { sourceGeneration: 1, generation: 1, owner: process },
    roots: { sourceRoot: "C:/private/source", deploymentRoot: "C:/private/deployment", sourceFileId: "a".repeat(48), deploymentFileId: "b".repeat(48) },
    directories: { sourceRoot: "C:/private/source", deploymentRoot: "C:/private/deployment", sourceDirectoryFileId: "c".repeat(48), deploymentDirectoryFileId: "d".repeat(48), deploymentId },
    controller: { launchId: "controller", generation: 1, process } }, operation: { directory: "C:/private/operation", intent: ref } });
const intent = { operationId: "operation", jobName: "Local\\selfedit-operation", jobId: "job", sessionId: "session", attempt: 1, owner: { processId: 7, creationTime: "12345" } };
const execution = { kind: "self_edit" as const, configuration: ref, sourceWorker: ref, runtimeWorker: ref, storageWorker: ref };
const job: SelfEditJob = { jobId: "job", requestId: "request", tenant: "tenant", sessionId: "session", callerId: "person", callerKind: AiCallerKind.User,
  parentPolicy: { state: PS.Uncaptured }, issueId: null, target: { repoIdentity: "repo", baseCheckout: "base", baseRef: "refs/heads/main", capturedBaseSha: "a".repeat(40), deploymentId, deployedBuildId: "old" },
  authorization: { executionMode: "trusted_same_user", worktree: true, envCopy: false, localMerge: true, restart: true, commands: [{ purpose: "gate", argv: ["git", "status"], timeoutMs: 1000 }] },
  deadline: new Date(Date.now() + 60000).toISOString(), attempt: 1, revision: 1, leaseGeneration: 1, leaseReceiptId: "lease", appliedEventIds: [], phase: P.Requested };

test("Source port verifies only actual job, session, controller and registered configuration scope without manufacturing caller authority", () => {
  const before = structuredClone(job); assertDriverSourceScope(job, envelope, intent, execution, ref); expect(job).toEqual(before);
});

test.each(["tenant", "job", "attempt", "session", "controller_birth", "config", "script", "expired", "initial_policy", "resume_policy", "policy_digest", "policy_outside_job_root", "policy_relative"])("Source port scope refuses %s before launch", fault => {
  const input = structuredClone(envelope), operation = structuredClone(intent); let expected = structuredClone(job);
  if (fault === "tenant") input.tenant = "another";
  if (fault === "job") input.jobId = "another";
  if (fault === "attempt") input.startAttempt++;
  if (fault === "session") operation.sessionId = "another";
  if (fault === "controller_birth") operation.owner.creationTime = "999";
  if (fault === "config") input.config.digest = "b".repeat(64);
  if (fault === "script") input.launch.manifest.path = "C:/private/other-script.json";
  if (fault === "policy_digest") input.policy.digest = "b".repeat(64);
  if (fault === "policy_outside_job_root") input.policy.path = "C:/private/deployment/jobs/other/policy.json";
  if (fault === "policy_relative") input.policy.path = "policy.json";
  if (fault === "expired") expected = { ...expected, deadline: new Date(Date.now() - 1).toISOString() };
  if (fault === "initial_policy") expected = { ...expected, parentPolicy: { state: PS.Captured, parentTurnId: "parent", startAttempt: 1, policyDigest: "f".repeat(64) } };
  if (fault === "resume_policy") input.mode = { kind: "resume", priorSource: { ...input.operation, controller: input.custody.controller } };
  expect(() => assertDriverSourceScope(expected, input, operation, execution, ref)).toThrow("driver_source_");
  expect(() => assertDriverSourceScope(job, envelope, intent, execution, { ...ref, digest: "c".repeat(64) })).toThrow("driver_source_scope_unconfirmed");
});

test("Source port cannot be constructed from bootstrap-only registration", () => {
  expect(() => bindDriverSourcePort({ execution: { kind: "bootstrap_only" }, envelope: async () => ref, readCanonical: async () => { throw new Error("must not run"); } }))
    .toThrow("self_edit_driver_execution_disabled");
});

test("Source port detaches construction inputs and refuses a canonical revision change after private envelope creation", async () => {
  const parent = resolve(tmpdir()), root = mkdtempSync(join(parent, "driver-source-port-"));
  try {
    await trustedSecretFiles.restrictDirectory(root);
    const operationPath = join(root, "operation.intent.json"); writeFileSync(operationPath, JSON.stringify(intent), { mode: 0o600 });
    const configPath = join(root, "config.json"), storageUrl = `libsql:${join(root, "engine.db")}`;
    writeFileSync(configPath, JSON.stringify({ version: 1, storageUrl, hostOptions: {}, git: { program: "C:/private/git.exe", digest: ref.digest }, source: { repoName: "repo", builder: "b", reviewer: "r", artifactKind: "file", artifactRelativePath: "a.js", permittedCredentialNames: ["BUILD_CREDENTIAL"], credentialNames: {}, sameUserExposureAccepted: true, syncedExposureAccepted: false, policy: ref } }), { mode: 0o600 });
    const registeredConfig = { path: configPath, digest: swapDigest(configPath) };
    const privateEnvelope = { ...structuredClone(envelope), config: registeredConfig, operation: { directory: root, intent: { path: operationPath, digest: swapDigest(operationPath) } } };
    const path = join(root, "envelope.json"); writeFileSync(path, JSON.stringify(privateEnvelope), { mode: 0o600 });
    // Transport data is a simulated trusted port for this pre-launch test; no native completion is claimed.
    const read: DriverCanonicalRead = { job: structuredClone(job), reference: ref, terminalUsage: { state: "unavailable", reason: "read_unavailable" },
      completion: driverRuntimeCompletionSchema.parse({ version: 1, kind: "job_read", snapshot: { jobId: job.jobId, sessionId: job.sessionId, tenant: job.tenant, attempt: 1,
        revision: 1, leaseGeneration: 1, phase: job.phase, target: { deploymentId } }, process,
        operation: { jobId: job.jobId, sessionId: job.sessionId, attempt: 1, operationId: "operation", jobName: intent.jobName, processId: process.pid,
          creationTime: process.createdAt, exitCode: 0, activeProcesses: 0, timedOut: false, durationMs: 1 },
        references: { manifest: ref, envelope: ref, intent: ref, nativeReceipt: ref, result: ref } }) };
    let originalReads = 0, replacementReads = 0;
    const input = { execution: { ...structuredClone(execution), configuration: registeredConfig },
      envelope: async (copy: DriverCanonicalRead) => { Object.assign(copy.job, { callerId: "changed-construction-copy" }); return { path, digest: swapDigest(path) }; },
      readCanonical: async (): Promise<DriverCanonicalRead> => { originalReads++; return { ...read, job: { ...job, revision: 2 } }; } };
    const source = bindDriverSourcePort(input);
    input.execution.sourceWorker.path = "C:/changed/manifest.json";
    input.readCanonical = async () => { replacementReads++; return read; };
    const pending = source(read, new AbortController().signal);
    Object.assign(read.job, { deadline: new Date(0).toISOString() });
    await expect(pending).rejects.toThrow("driver_source_port_unconfirmed");
    expect(originalReads).toBe(1); expect(replacementReads).toBe(0); expect(read.job.callerId).toBe("person");
  } finally {
    if (!resolve(root).startsWith(parent + sep)) throw new Error("fixture_cleanup_escape");
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}, 15000);
