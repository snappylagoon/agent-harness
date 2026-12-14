import { expect, test } from "bun:test";
import { driverCatchUpOffer, bindDriverCatchUp } from "../../scripts/selfedit/DriverCatchUp";
import { advance, initial } from "../core/SelfEdit.test";
import type { ManagedDesktopOffer } from "@agent-harness/app/sidecar/Managed";
import type { DriverCanonicalRead } from "../../scripts/selfedit/Driver";
import { driverRuntimeCompletionSchema } from "../../scripts/selfedit/DriverRuntime";
import { selfEditDeploymentId } from "@agent-harness/core";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, appendFileSync, rmSync, linkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { trustedSecretFiles } from "@agent-harness/sessions/selfedit";
import { swapDigest } from "../../scripts/selfedit/SwapFiles";
import type { SelfEditJob } from "@agent-harness/core";

const job = advance(9), process = { pid: 7, createdAt: "12345" }, ref = { path: "C:/private/manifest.json", digest: "a".repeat(64) };
// Metadata validation only: these are not native desktop ACKs or native process attestations.
const offer: ManagedDesktopOffer = { version: 1, clientTier: "desktop", owner: process, sourceGeneration: 1, leaseGeneration: 1,
  connectionRef: "connection", generation: 1, process, artifactDigest: "a".repeat(64), buildId: "build",
  context: { kind: "job", jobId: job.jobId, attempt: job.attempt, sessionId: job.sessionId, supervisorReceiptId: "supervisor", cursor: 1, turnIds: [], approvalIds: [] } };
function readOf(job: SelfEditJob): DriverCanonicalRead {
  return { job, reference: ref, terminalUsage: { state: "unavailable", reason: "descendant_unsettled" },
    completion: driverRuntimeCompletionSchema.parse({ version: 1, kind: "job_read", snapshot: { jobId: job.jobId, sessionId: job.sessionId, tenant: job.tenant, attempt: job.attempt,
      revision: job.revision, leaseGeneration: job.leaseGeneration, phase: job.phase, target: { deploymentId: job.target.deploymentId } }, process,
      operation: { jobId: job.jobId, sessionId: job.sessionId, attempt: job.attempt, operationId: "operation", jobName: "Local\\selfedit-operation", processId: process.pid,
        creationTime: process.createdAt, exitCode: 0, activeProcesses: 0, timedOut: false, durationMs: 1 },
      references: { manifest: ref, envelope: ref, intent: ref, nativeReceipt: ref, result: ref } }) };
}

test("catch-up offer metadata is detached and scoped to the canonical runtime transition", () => {
  const parsed = driverCatchUpOffer(job, offer); expect(parsed).toEqual(offer); expect(parsed).not.toBe(offer);
});

test.each(["bootstrap", "api_fixture", "job", "attempt", "session", "source_not_handed_off"])("catch-up refuses %s before envelope construction", fault => {
  let input = structuredClone(offer);
  if (fault === "bootstrap") input = { ...input, context: { kind: "bootstrap" } };
  if (fault === "api_fixture") input = { ...input, clientTier: "api_fixture" };
  if (input.context.kind === "job") {
    if (fault === "job") input = { ...input, context: { ...input.context, jobId: "other" } };
    if (fault === "attempt" && input.context.kind === "job") input = { ...input, context: { ...input.context, attempt: input.context.attempt + 1 } };
    if (fault === "session" && input.context.kind === "job") input = { ...input, context: { ...input.context, sessionId: "other" } };
  }
  expect(() => driverCatchUpOffer(fault === "source_not_handed_off" ? initial() : job, input)).toThrow();
});

test("catch-up cannot construct a Runtime operation for an API fixture offer", async () => {
  let constructed = 0;
  const read = readOf(job);
  const catchUp = bindDriverCatchUp({ execution: { configuration: ref, runtimeWorker: ref }, envelope: async () => { constructed++; return ref; }, readCanonical: async () => read });
  await expect(catchUp(read, { kind: "catch_up", offer: { ...offer, clientTier: "api_fixture" }, journal: ref }, new AbortController().signal))
    .rejects.toThrow("driver_catch_up_unconfirmed");
  expect(constructed).toBe(0);
});

test.each(["ordinary", "existing_leaf", "same_leaf", ...(globalThis.process.platform === "win32" ? ["case_alias"] : []), "hard_link"])("catch-up snapshot %s preserves the live journal and refuses existing aliases before dispatch", async fault => {
  const parent = resolve(tmpdir()), root = mkdtempSync(join(parent, "catch-up-journal-"));
  try {
    await trustedSecretFiles.restrictDirectory(root);
    const deploymentId = selfEditDeploymentId("d".repeat(48)), seed = initial();
    const read = readOf(advance(9, true, { ...seed, target: { ...seed.target, deploymentId } }));
    const jobRoot = join(root, "jobs", read.job.jobId), directory = join(jobRoot, "source", "1", "operation"); mkdirSync(directory, { recursive: true }); await trustedSecretFiles.restrictDirectory(directory);
    const liveJournal = join(fault === "same_leaf" || fault === "case_alias" ? directory : jobRoot, "live.jsonl");
    const snapshot = fault === "same_leaf" ? liveJournal : fault === "case_alias" ? liveJournal.toUpperCase() : join(directory, "journal.jsonl");
    const intent = join(directory, "operation.intent.json"), envelope = join(directory, "envelope.json");
    const bytes = "test-owned-journal-bytes\n"; writeFileSync(liveJournal, bytes, { mode: 0o600 });
    if (fault === "existing_leaf") writeFileSync(snapshot, bytes, { mode: 0o600 });
    if (fault === "hard_link") linkSync(liveJournal, snapshot);
    writeFileSync(intent, JSON.stringify({ jobId: read.job.jobId, sessionId: read.job.sessionId, attempt: read.job.attempt, operationId: "operation", jobName: "Local\\selfedit-operation",
      owner: { processId: process.pid, creationTime: process.createdAt } }), { mode: 0o600 });
    const digest = swapDigest(liveJournal);
    writeFileSync(envelope, JSON.stringify({ version: 1, kind: "commit_runtime", jobId: read.job.jobId, tenant: read.job.tenant, deploymentId, config: ref,
      engine: { launchId: "engine", generation: offer.generation, process: offer.process }, offer,
      journal: { path: snapshot, digest }, outputPath: join(directory, "result.json"), operation: { directory, intent: { path: intent, digest: swapDigest(intent) } },
      custody: { helper: { program: join(root, "helper.exe"), digest: ref.digest }, pipeName: "private", lease: { owner: process, sourceGeneration: 1, generation: 1 },
        roots: { sourceRoot: join(root, "source"), deploymentRoot: root, sourceFileId: "a".repeat(48), deploymentFileId: "b".repeat(48) },
        directories: { sourceRoot: join(root, "source"), deploymentRoot: root, sourceDirectoryFileId: "c".repeat(48), deploymentDirectoryFileId: "d".repeat(48), deploymentId },
        controller: { launchId: "controller", generation: 1, process } } }), { mode: 0o600 });
    let reread = 0;
    const catchUp = bindDriverCatchUp({ execution: { configuration: ref, runtimeWorker: ref }, envelope: async () => ({ path: envelope, digest: swapDigest(envelope) }),
      readCanonical: async () => { reread++; return { ...read, job: { ...read.job, revision: read.job.revision + 1 } }; } });
    await expect(catchUp(read, { kind: "catch_up", offer, journal: { path: liveJournal, digest } }, new AbortController().signal)).rejects.toThrow("driver_catch_up_unconfirmed");
    expect(reread).toBe(fault === "ordinary" ? 1 : 0);
    expect(readFileSync(snapshot, "utf8")).toBe(bytes);
    appendFileSync(liveJournal, "later\n");
    expect(readFileSync(liveJournal, "utf8")).toBe(bytes + "later\n");
    if (fault === "ordinary" || fault === "existing_leaf") expect(swapDigest(snapshot)).toBe(digest);
  } finally {
    if (!resolve(root).startsWith(parent + sep)) throw new Error("fixture_cleanup_escape");
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}, 15000);
