import { afterAll, expect, test } from "bun:test";
import { closeSync, copyFileSync, fsyncSync, openSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ManualClock } from "@agent-harness/core/Clock";
import { AiTurnOutcome } from "@agent-harness/agent";
import { SelfEditPhase as P, SelfEditEventKind as E, newId } from "@agent-harness/core";
import { createHostSelfEditPreparation } from "@agent-harness/host/selfedit/Preparation";
import { SelfEditJobsService } from "@agent-harness/sessions/services";
import { runSelfEditOwnedProcess, observeSelfEditOperation, selfEditProcessIdentity } from "@agent-harness/sessions/selfedit/Process";
import type { SelfEditOperationIntent } from "@agent-harness/sessions/selfedit/Process";
import { reserveSelfEditChild } from "../../scripts/selfedit/Lock";
import { seedSession, START } from "../db/support";
import { ann } from "../sessions/ServicesCSupport";
import { world, cleanupSelfEditRunFixtures, CANARY, runGit } from "../sessions/SelfEditRunsSupport";
import { RecoveryGrantMode as Grant, openRecoveryHost, runRecoveryController, assertRecoveryStopped, fixtureFact, type RecoveryFixture } from "../support/SelfEditRecoverySupport";
import type { SelfEditPreparationReceipt } from "@agent-harness/sessions/selfedit";
import { selfEditParentRef } from "@agent-harness/sessions/selfedit/Bindings";

const roots: string[] = [];
const baselines = new Map<string, ReturnType<typeof baseline>>();
afterAll(async () => {
  // Native completion and every Host close are checked before removing these owned disposable paths.
  cleanupSelfEditRunFixtures();
  for (const root of roots.splice(0)) {
    if (!resolve(root).startsWith(resolve(join(tmpdir(), "selfedit-host-recovery-")))) throw new Error("Unexpected recovery fixture root");
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
async function baseline(grant: RecoveryFixture["grant"]) {
  const began = Date.now(), progress = (name: string) => console.log("[recovery-baseline:" + grant + "] " + name + " " + Math.round((Date.now() - began) / 1000) + "s");
  const root = mkdtempSync(join(tmpdir(), "selfedit-host-recovery-")); roots.push(root);
  // Supported SQLite control storage makes resource closure deterministic on Windows; candidate boot remains libSQL.
  const baseConfig = { root, url: "sqlite:" + join(root, "host.db").replaceAll("\\", "/"), projectBase: join(root, "projects") };
  const host = await openRecoveryHost(baseConfig);
  const clock = new ManualClock(START), env = await host.env({ clock, heartbeatSeconds: 0 }), unit = env.uow;
  try {
    const seeded = await seedSession(unit, { ownerId: "ann" }); await unit.commit();
    await host.updateSessionSettings({ caller: ann, sessionId: seeded.session.id, config: { operations: { title: { enabled: false }, memory: { enabled: false }, summaries: { enabled: false } } } });
    const w = await world({ parentRef: jobId => selfEditParentRef(jobId, 1), foundation: { ...seeded, uow: unit, clock, env } });
    const captureRoot = join(root, "captures"), leaseRoot = join(root, "lease"), preparationLeaseRoot = join(root, "preparation-lease"), controllerDirectory = join(root, "controller");
    for (const path of [captureRoot, leaseRoot, preparationLeaseRoot, controllerDirectory]) mkdirSync(path);
    const binary = join(root, "lease.exe"), compile = Bun.spawnSync(["rustc", "--edition", "2021", "scripts/selfedit/PromotionLease.rs", "-o", binary], { timeout: 20000, stdout: "pipe", stderr: "pipe", windowsHide: true }); expect(compile.exitCode).toBe(0);
    const f: RecoveryFixture = { ...baseConfig, jobId: w.job.jobId, sessionId: w.session.id, parentTurnId: w.parentTurn.id, issueNumber: w.issue.number, captureRoot, leaseRoot, preparationLeaseRoot, binary, base: w.base, command: w.command, add: w.add, commit: w.commit, controllerDirectory, controllerOperation: newId(), grant, staleFence: false, forgedRecovery: false, cancelAfterCleanup: false };
    const { repoIdentity: _repo, capturedBaseSha: _sha, ...request } = w.capture;
    const factory = createHostSelfEditPreparation({ host, caller: ann, jobId: f.jobId, captureRoot,
      exclusive: async (_job, attempt, action) => { const release = await reserveSelfEditChild(binary, preparationLeaseRoot, { jobId: f.jobId, attempt, deploymentId: "synthetic" }); try { return await action(); } finally { await release(); } },
      assertStopped: job => assertRecoveryStopped(f, host, job),
    });
    expect(await factory.capture(request)).toEqual(w.capture);
    if (grant === Grant.Full) await expect(factory.preparation.prepare({ ...w.capture, permittedCredentialNames: ["UNPERMITTED"] })).rejects.toThrow("Original persisted preparation capture differs");
    const sourceEnv = readFileSync(w.capture.envSource), initialHead = runGit(["rev-parse", "HEAD"], w.base);
    await unit[Symbol.asyncDispose](); await host.dispose(); progress("captured-original-scope");
    const configPath = join(root, "fixture.json"); writeFileSync(configPath, JSON.stringify(f));
    const environment: Record<string, string> = {}; for (const name of ["PATH", "SystemRoot", "TEMP", "TMP"]) if (process.env[name]) environment[name] = process.env[name]!;
    let safeOutput = true, nativeOutput = "";
    const ownerIdentity = selfEditProcessIdentity();
    const controllerIntent: SelfEditOperationIntent = { operationId: f.controllerOperation, jobName: "Local\\selfedit-" + f.controllerOperation, jobId: f.jobId, attempt: 1, sessionId: f.sessionId, owner: ownerIdentity };
    const intentFile = openSync(join(controllerDirectory, f.controllerOperation + ".intent.json"), "wx", 0o600);
    try { writeFileSync(intentFile, JSON.stringify(controllerIntent)); fsyncSync(intentFile); } finally { closeSync(intentFile); }
    const controller = await runSelfEditOwnedProcess({ owner: ownerIdentity, jobId: f.jobId, attempt: 1, sessionId: f.sessionId, operationId: f.controllerOperation, executable: process.execPath, arguments: ["--no-env-file", "tests/scripts/fixtures/SelfEditRecoveryController.ts", configPath], cwd: process.cwd(), environment, timeoutMs: 90000, signal: new AbortController().signal, receiptPath: join(controllerDirectory, f.controllerOperation + ".json"), receive: chunk => { nativeOutput = (nativeOutput + chunk.toString()).slice(-32768); if (nativeOutput.includes(CANARY) || nativeOutput.includes(Buffer.from(CANARY).toString("base64"))) { safeOutput = false; throw new Error("Synthetic credential escaped controller"); } } });
    if (controller.exitCode !== 0 && safeOutput) console.error(nativeOutput);
    expect(controller.exitCode).toBe(0); expect(controller.timedOut).toBe(false); expect(controller.activeProcesses).toBe(0); expect(safeOutput).toBe(true);
    expect(observeSelfEditOperation(controllerIntent, controllerDirectory).state).toBe("stopped"); progress("actual-first-controller-exited");
    const reader = await openRecoveryHost(f);
    let stopped;
    try {
      stopped = await reader.withEnv(env => new SelfEditJobsService({ uow: env.uow, access: env.access, tenant: reader.tenant }).get(ann, f.jobId));
      expect(stopped.phase).toBe(P.Blocked); await assertRecoveryStopped(f, reader, stopped);
    } finally { await reader.dispose(); }
    const checkpoint = "checkpoint" in stopped ? stopped.checkpoint : stopped;
    if (!("candidate" in checkpoint)) throw new Error("Actual controller did not retain a committed candidate");
    const worktree = checkpoint.candidate.workspace.rootPath, candidate = checkpoint.candidate.candidateSha;
    expect(candidate).not.toBe(initialHead); expect(existsSync(join(worktree, ".env"))).toBe(false);
    writeFileSync(join(w.base, "advanced.txt"), "synthetic advance"); runGit(["add", "advanced.txt"], w.base); runGit(["commit", "-qm", "base advanced"], w.base);
    const advanced = runGit(["rev-parse", "HEAD"], w.base);
    // Fork only closed disposable control storage. All authority/native receipts were produced by the actual first controller.
    const snapshot = join(root, "stopped.db"); copyFileSync(join(root, "host.db"), snapshot);
    return { f, w, worktree, candidate, advanced, sourceEnv, snapshot };
  } finally { await unit.rollback(); await host.dispose(); }
}

test.each(["changed_identity", "new_sync_exposure", "missing_receipt", "missing_capture", "missing_policy", "unknown_stop", "stale_fence", "forged_handle", "cancelled", "cancel_after_cleanup", "denied", "manual_declined", "success"] as const)("actual Host candidate recovery enforces %s", async mode => {
  if (process.platform !== "win32") return;
  const grant = mode === "denied" ? Grant.Deny : mode === "manual_declined" ? Grant.Ask : Grant.Full;
  if (!baselines.has(grant)) baselines.set(grant, baseline(grant));
  const b = await baselines.get(grant)!;
  const database = join(b.f.root, mode + ".db"); copyFileSync(b.snapshot, database);
  const f = { ...b.f, url: "sqlite:" + database.replaceAll("\\", "/"), staleFence: mode === "stale_fence", forgedRecovery: mode === "forged_handle", cancelAfterCleanup: mode === "cancel_after_cleanup" };
  const host = await openRecoveryHost(f), slot = join(b.w.capture.workspacesRoot, "selfedit-" + f.jobId);
  const backups = [join(f.captureRoot, f.jobId, "capture.json"), join(slot, "env-ready.json"), join(slot, "storage", "parent-policy.json"), join(f.controllerDirectory, f.controllerOperation + ".json"), join(b.worktree, ".git")].map(path => ({ path, bytes: readFileSync(path) }));
  try {
    const stopped = await host.withEnv(env => new SelfEditJobsService({ uow: env.uow, access: env.access, tenant: host.tenant }).get(ann, f.jobId));
    await assertRecoveryStopped(f, host, stopped);
    await host.withEnv(env => new SelfEditJobsService({ uow: env.uow, access: env.access, tenant: host.tenant }).apply(fixtureFact(stopped, { kind: E.EffectsReconciled, payload: { receiptId: f.controllerOperation } })));
    const job = await host.withEnv(async env => { const service = new SelfEditJobsService({ uow: env.uow, access: env.access, tenant: host.tenant }); const current = await service.get(ann, f.jobId); return service.retry(ann, { jobId: f.jobId, commandId: "synthetic-recovery", expectedRevision: current.revision }); });
    expect(job.phase).toBe(P.Verifying);
    if (mode === "changed_identity") { const other = join(f.root, "other-repo"); mkdirSync(other); runGit(["init", "-qb", "main"], other); runGit(["-c", "user.name=synthetic", "-c", "user.email=synthetic@example.test", "commit", "-qm", "other", "--allow-empty"], other); writeFileSync(join(b.worktree, ".git"), "gitdir: " + join(other, ".git").replaceAll("\\", "/") + "\n"); }
    if (mode === "new_sync_exposure") writeFileSync(join(b.w.base, ".stfolder"), "synthetic sync marker");
    if (mode === "missing_receipt") await rm(join(slot, "env-ready.json"));
    if (mode === "missing_capture") await rm(join(f.captureRoot, f.jobId, "capture.json"));
    if (mode === "missing_policy") await rm(join(slot, "storage", "parent-policy.json"));
    if (mode === "unknown_stop") await rm(join(f.controllerDirectory, f.controllerOperation + ".json"));
    if (mode === "cancelled") await host.withEnv(async env => { const service = new SelfEditJobsService({ uow: env.uow, access: env.access, tenant: host.tenant }); const current = await service.get(ann, f.jobId); await service.cancel(ann, { jobId: f.jobId, commandId: "cancel-recovery", expectedRevision: current.revision }); });
    await host.dispose();
    const result = await runRecoveryController(f, false);
    console.log("[recovery:" + mode + "] fresh-controller-closed");
    if (mode === "changed_identity") writeFileSync(join(b.worktree, ".git"), backups.at(-1)!.bytes);
    expect((result.response as { status: string }).status).toBe(mode === "success" ? AiTurnOutcome.Completed : AiTurnOutcome.Failed);
    expect(JSON.stringify(result).includes(CANARY)).toBe(false); expect(JSON.stringify(result).includes(Buffer.from(CANARY).toString("base64"))).toBe(false);
    expect(existsSync(join(b.worktree, ".env"))).toBe(false); expect(existsSync(join(b.worktree, ".env.partial"))).toBe(false);
    expect(readFileSync(b.w.capture.envSource).equals(b.sourceEnv)).toBe(true);
    expect(runGit(["rev-parse", "HEAD"], b.w.base)).toBe(b.advanced); expect(runGit(["rev-parse", "HEAD"], b.worktree)).toBe(b.candidate);
    if (mode === "success") { const receipt = result.receipt as SelfEditPreparationReceipt; expect(result.gateReceipt).toBeDefined(); expect(existsSync(receipt.execution.storagePath)).toBe(true); expect(readFileSync(join(b.worktree, "process-proof.txt"), "utf8")).toBe(b.worktree); }
    else expect(result.gateReceipt).toBeUndefined();
    if (mode === "cancel_after_cleanup") { expect(result.bindingOpened).toBe(false); expect(result.job.phase).toBe(P.Cancelling); }
    expect(existsSync(join(b.w.base, "live-user.db"))).toBe(false);
  } finally { await host.dispose(); if (mode === "new_sync_exposure") await rm(join(b.w.base, ".stfolder")); for (const saved of backups) writeFileSync(saved.path, saved.bytes, { mode: 0o600 }); }
}, 240000);
