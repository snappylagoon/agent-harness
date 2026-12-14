import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { runGit, trustedWorktreeGit } from "@agent-harness/plugin-projects";
import { AiCallerSchema, SelfEditParentPolicyState as PS, SelfEditEventKind as E, SelfEditPhase as P, type SelfEditJob } from "@agent-harness/core";
import { SelfEditJobsService } from "@agent-harness/sessions/services";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import { EventType } from "@agent-harness/event-bus";
import type { MikroSessionUnitOfWork } from "@agent-harness/storage/orm/mikro/UnitOfWork";
import { SelfEditIntegrationAdapter, integrationCommandDigest, type IntegrationPorts } from "../../scripts/selfedit/Integrate";
import { NativePromotionFence, reserveSelfEditChild } from "../../scripts/selfedit/Lock";
import { SelfEditSourceGit } from "../../scripts/selfedit/SourceGit";
import { SelfEditArtifactKind } from "../../scripts/selfedit/Artifacts";
import { publishSwapFile, swapDigest } from "../../scripts/selfedit/SwapFiles";
import { SelfEditUsageState, SelfEditUsageUnavailable } from "@agent-harness/sessions/selfedit/Usage";
import { usageTotals } from "@agent-harness/sessions/repositories/Usage";
import { runSelfEditOwnedProcess, selfEditProcessIdentity } from "@agent-harness/sessions/selfedit/Process";
import { seedSession } from "../db/support";
import { openTestStore, until } from "../event-bus/StoreSupport";

const ann = AiCallerSchema.parse({ id: "ann" });
const git = trustedWorktreeGit();
let nativeRoot: string;
let binary: string;
const cleanups: (() => Promise<void>)[] = [];
beforeAll(() => {
  nativeRoot = mkdtempSync(join(tmpdir(), "s4-native-")); binary = join(nativeRoot, "promotion-lease.exe");
  const built = Bun.spawnSync(["rustc", "--edition", "2021", "scripts/selfedit/PromotionLease.rs", "-o", binary], { stdout: "pipe", stderr: "pipe", timeout: 20000, windowsHide: true });
  if (built.exitCode !== 0) throw new Error(`native lease compile failed: ${built.stderr.toString().slice(-2000)}`);
});
afterAll(() => rmSync(nativeRoot, { recursive: true, force: true }));
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

async function fixture(bulkFiles = 0) {
  const root = mkdtempSync(join(tmpdir(), "s4-integration-"));
  const base = join(root, "base"), candidate = join(root, "candidate"), trials = join(root, "trials"), proofs = join(root, "proofs"), deployment = join(root, "deployment");
  for (const dir of [base, trials, proofs]) mkdirSync(dir);
  runGit(["init", "-qb", "main"], base); runGit(["config", "user.name", "fixture"], base); runGit(["config", "user.email", "fixture@example.test"], base);
  writeFileSync(join(base, ".gitignore"), "artifact.bin\nwork/\n"); writeFileSync(join(base, "base.txt"), "base\n");
  runGit(["add", "."], base); runGit(["commit", "-qm", "base"], base);
  const capturedBaseSha = git(["rev-parse", "HEAD"], base);
  git(["worktree", "add", "-b", "candidate", candidate, capturedBaseSha], base);
  if (bulkFiles) {
    mkdirSync(join(candidate, "bulk"));
    for (let i = 0; i < bulkFiles; i++) writeFileSync(join(candidate, "bulk", `${String(i).padStart(6, "0")}.txt`), "synthetic checkout payload\n");
  }
  writeFileSync(join(candidate, "feature.txt"), "candidate\n"); runGit(["add", "."], candidate); runGit(["commit", "-qm", "candidate"], candidate);
  const candidateSha = git(["rev-parse", "HEAD"], candidate);
  const store = await openTestStore(); const uow = await store.storage.unitOfWork() as MikroSessionUnitOfWork;
  const { session } = await seedSession(uow); await uow.commit();
  const jobId = randomUUID();
  const gate = join(root, "gate.ts");
  writeFileSync(gate, 'import{readFileSync,writeFileSync}from"node:fs";if(process.env.S4_FIXTURE_FAIL_GATE==="1")process.exit(1);writeFileSync("artifact.bin",readFileSync("base.txt","utf8")+readFileSync("feature.txt","utf8"));');
  const binding = { childSessionId: "builder", childTurnId: "ct", parentTurnId: "pt", parentCallId: "pc", projectId: "p", workspaceId: "w", issueId: "i" };
  const job: SelfEditJob = { jobId, requestId: randomUUID(), tenant: "default", callerId: ann.id, sessionId: session.id, issueId: "i", attempt: 1, revision: 0,
    callerKind: ann.kind, parentPolicy: { state: PS.Captured, parentTurnId: binding.parentTurnId, startAttempt: 1, policyDigest: "f".repeat(64) },
    deadline: new Date(Date.now() + 120000).toISOString(), leaseGeneration: 0, leaseReceiptId: null, appliedEventIds: [],
    target: { repoIdentity: git(["rev-parse", "--path-format=absolute", "--git-common-dir"], base), baseCheckout: base, baseRef: "refs/heads/main", capturedBaseSha, deploymentId: "fixture-deployment", deployedBuildId: "fixture-old" },
    authorization: { worktree: true, envCopy: false, localMerge: true, restart: true, executionMode: "trusted_same_user", commands: [
      { purpose: "candidate", argv: ["git", "commit", "-qm", "candidate-only-commit"], timeoutMs: 10000 },
      { purpose: "gate", argv: [process.execPath, "--no-env-file", gate], timeoutMs: 10000 },
    ] },
    phase: P.Integrating, candidate: { workspace: { workspaceId: "w", rootPath: candidate, branch: "candidate", receiptId: "prepared" }, candidateSha, builder: binding, reviewer: { ...binding, childSessionId: "reviewer" } } };
  await uow.selfEditJobs.add(job); await uow.commit();
  const service = new SelfEditJobsService({ uow, tenant: "default", access: new OwnerOnly("default") });
  const fences: NativePromotionFence[] = [];
  const acquire = async () => {
    const current = await read();
    const fence = await NativePromotionFence.acquire(binary, job.target.repoIdentity, deployment, { jobId, attempt: current.attempt, deploymentId: job.target.deploymentId });
    fences.push(fence); return fence;
  };
  async function read() { const value = await service.get(ann, jobId); await uow.commit(); return value; }
  let gateRuns = 0, reviews = 0;
  const behavior = { failGate: false, rejectReview: false, corruptReview: false, throwReview: false, policyChanged: false, interrupt: "" as string, now: Date.now() };
  const ports: IntegrationPorts = { read, trialRoot: trials, proofRoot: proofs, deploymentRoot: deployment, now: () => behavior.now,
    usage: async () => ({ state: SelfEditUsageState.Priced, costUsd: "0", totals: usageTotals(), turnIds: [binding.parentTurnId], asOfParentTurnId: binding.parentTurnId, asOfParentSeq: 0 }),
    apply: async event => {
      if (behavior.interrupt === "after_ff" && event.kind === E.BaseFastForwarded) throw new Error("fixture crash after FF");
      if (behavior.interrupt === "cancel_after_ff" && event.kind === E.BaseFastForwarded) {
        const current = await read(); await service.cancel(ann, { jobId, commandId: behavior.interrupt, expectedRevision: current.revision }); await uow.commit();
        throw new Error("fixture cancellation after FF before result");
      }
      const next = await service.apply(event); await uow.commit();
      if (behavior.interrupt === "cancel_before_ff" && event.kind === E.PromotionAuthorized) {
        await service.cancel(ann, { jobId, commandId: behavior.interrupt, expectedRevision: next.revision }); await uow.commit();
        throw new Error("fixture cancellation around FF");
      }
      if (behavior.interrupt === "before_ff" && event.kind === E.PromotionAuthorized) throw new Error("fixture crash before FF");
      return next;
    },
    policy: () => ({ protectedPaths: [], maxUsd: 0, autoApprove: { enabled: true, maxFiles: behavior.policyChanged ? 49 : 50, maxInsertions: 1000, allowedPaths: ["base", "feature", ".gitignore"] } }),
    run: async (command, context) => {
      gateRuns++; const start = performance.now();
      const child = Bun.spawn([...command.argv], { cwd: context.rootPath, stdout: "ignore", stderr: "ignore", timeout: command.timeoutMs,
        env: { PATH: process.env.PATH ?? "", SystemRoot: process.env.SystemRoot ?? "", TEMP: process.env.TEMP ?? "", TMP: process.env.TMP ?? "", S4_FIXTURE_FAIL_GATE: behavior.failGate ? "1" : "0" } });
      const stop = () => child.kill(); context.signal?.addEventListener("abort", stop, { once: true });
      let exitCode: number; try { exitCode = await child.exited; } finally { context.signal?.removeEventListener("abort", stop); }
      return { exitCode, durationMs: performance.now() - start, receiptId: randomUUID(), commandDigest: integrationCommandDigest(command), errorCount: 0 };
    },
    artifact: context => join(context.rootPath, "artifact.bin"),
    review: async pins => {
      reviews++; const current = await read(); if (current.phase !== P.Proving) throw new Error("fixture phase");
      await ports.apply({ eventId: randomUUID(), jobId, attempt: current.attempt, expectedRevision: current.revision, leaseGeneration: current.leaseGeneration,
        occurredAt: new Date(behavior.now).toISOString(), kind: E.ReviewerBound, payload: { ...binding, childSessionId: "final-reviewer", workspaceId: current.integration.trialWorkspace.workspaceId } });
      if (behavior.throwReview) throw new Error("fixture failed after durable child bind");
      return { ...pins, mergeSha: behavior.corruptReview ? capturedBaseSha : pins.mergeSha, receiptId: randomUUID(), reviewerSessionId: "final-reviewer", accepted: !behavior.rejectReview, unresolvedFindings: 0 };
    },
    approval: { publish: async () => { throw new Error("unexpected extra approval"); }, wait: async () => null },
  };
  // The actual native owner creates/checks the private deployment root before any proof uses it.
  const fence = await acquire();
  cleanups.push(async () => { for (const f of fences) await f.release(); await uow.rollback(); await store.close(); rmSync(root, { recursive: true, force: true }); });
  return { root, base, candidate, proofs, trials, deployment, job, service, uow, read, ports, adapter: new SelfEditIntegrationAdapter(ports), fence, acquire, behavior, counts: () => ({ gateRuns, reviews }) };
}

test.each([SelfEditUsageUnavailable.Ledger, SelfEditUsageUnavailable.Unpriced])("promotion proof refuses %s usage before approval", async reason => {
  const f = await fixture(); let asked = 0;
  const adapter = new SelfEditIntegrationAdapter({ ...f.ports, usage: async () => ({ state: SelfEditUsageState.Unavailable, reason }),
    approval: { publish: async () => { asked++; }, wait: async () => "approve" } });
  await expect(adapter.prove()).rejects.toThrow("integration_usage_unavailable");
  expect(asked).toBe(0);
  expect((await f.read()).phase).toBe(P.Blocked);
}, 30000);

test("priced proof preserves the exact above-cap decimal and active-parent snapshot in approval", async () => {
  const f = await fixture(); const cost = "0.300000000000000001"; let asked: unknown;
  const adapter = new SelfEditIntegrationAdapter({ ...f.ports, policy: () => ({ ...f.ports.policy(), maxUsd: 0.3 }),
    usage: async () => ({ state: SelfEditUsageState.Priced, costUsd: cost, totals: usageTotals({ costUsd: cost, messages: 1 }), turnIds: ["pt"], asOfParentTurnId: "pt", asOfParentSeq: 17 }),
    approval: { publish: async request => { asked = request; }, wait: async () => "reject" } });
  await expect(adapter.prove()).rejects.toThrow("integration_policy_rejected");
  expect(asked).toMatchObject({ costUsd: cost, costAsOf: { parentTurnId: "pt", parentSeq: 17, turnCount: 1 } });
}, 30000);

describe.skipIf(process.platform !== "win32")("S4 real local integration and native fences", () => {
  test.each(["valid", "companion_changed"] as const)("final script manifest pins the whole reviewed build: %s", async mode => {
    const f = await fixture(), before = git(["rev-parse", "HEAD"], f.base);
    const command = f.job.authorization.commands.find(command => command.purpose === "gate")!;
    const runtime = { program: process.execPath, digest: swapDigest(process.execPath) };
    writeFileSync(command.argv[2]!, `import{mkdirSync,writeFileSync,readFileSync,statSync}from"node:fs";import{createHash}from"node:crypto";mkdirSync("work/bundle",{recursive:true});writeFileSync("work/bundle/engine.js","export const fixture=true;");writeFileSync("work/bundle/addon.asset","reviewed companion");const file=path=>({path,digest:createHash("sha256").update(readFileSync("work/bundle/"+path)).digest("hex"),bytes:statSync("work/bundle/"+path).size});writeFileSync("work/bundle/manifest.json",JSON.stringify({version:1,tier:"trusted_bun_script",buildId:"fixture",runtime:${JSON.stringify(runtime)},entry:file("engine.js"),assets:[file("addon.asset")]}));`);
    const adapter = new SelfEditIntegrationAdapter({ ...f.ports, artifact: context => ({ kind: SelfEditArtifactKind.BunScriptBundle, path: join(context.rootPath, "work/bundle/manifest.json") }) });
    const proof = await adapter.prove(), companion = join(proof.trialPath, "work/bundle/addon.asset");
    expect(proof.artifactDigest).toBe(swapDigest(proof.artifact.path));
    if (mode === "companion_changed") {
      writeFileSync(companion, "tampered companion");
      let failed = false; try { await adapter.promote(f.fence); } catch { failed = true; }
      expect(failed).toBe(true); expect(git(["rev-parse", "HEAD"], f.base)).toBe(before);
    } else {
      expect((await adapter.promote(f.fence)).phase).toBe(P.Handoff);
      expect(() => writeFileSync(companion, "changed")).toThrow();
    }
  }, 60000);
  test("detached final commit is built/reviewed exactly, then FF updates ref, index and source outcome once", async () => {
    const f = await fixture(); const original = git(["rev-parse", "HEAD"], f.base);
    const proof = await f.adapter.prove();
    expect(proof.gates).toHaveLength(1);
    expect(git(["rev-parse", "HEAD"], f.base)).toBe(original);
    expect(proof.mergeSha).not.toBe(f.job.phase === P.Integrating ? f.job.candidate.candidateSha : "");
    expect(proof.artifactDigest).toBe(createHash("sha256").update(readFileSync(proof.artifact.path)).digest("hex"));
    const promoted = await f.adapter.promote(f.fence);
    expect(promoted).toMatchObject({ phase: P.Handoff, source: { mergeSha: proof.mergeSha, artifactDigest: proof.artifactDigest } });
    expect(git(["rev-parse", "HEAD"], f.base)).toBe(proof.mergeSha);
    expect(git(["write-tree"], f.base)).toBe(proof.treeSha);
    await expect(f.adapter.promote(f.fence)).rejects.toMatchObject({ code: "integration_wrong_phase" });
    expect(() => writeFileSync(proof.artifact.path, "changed")).toThrow();
  }, 60000);
  test("real competing native owner is refused and generations advance after release", async () => {
    const f = await fixture(); await f.fence.assert({ jobId: f.job.jobId, attempt: 1, deploymentId: f.job.target.deploymentId });
    await expect(f.acquire()).rejects.toThrow();
    const old = f.fence.receipt; await f.fence.release(); const next = await f.acquire();
    expect(next.receipt.generation).toBeGreaterThan(old.generation);
    expect(next.receipt.owner.createdAt).toMatch(/^[0-9]+$/);
    expect(next.receipt.owner.pid).not.toBe(old.owner.pid);
    await expect(next.assert({ jobId: "foreign", attempt: 1, deploymentId: f.job.target.deploymentId })).rejects.toThrow("lost");
  }, 60000);
  test.each(["dirty", "in_progress", "candidate_changed", "candidate_branch", "base_branch", "artifact_changed", "proof_changed", "expired", "policy_changed", "cancelled_job"])("%s refuses promotion without changing the base", async kind => {
    const f = await fixture(); const proof = await f.adapter.prove(); const before = git(["rev-parse", "HEAD"], f.base);
    if (kind === "dirty") writeFileSync(join(f.base, "untracked"), "user content");
    if (kind === "in_progress") writeFileSync(join(f.base, ".git", "CHERRY_PICK_HEAD"), before);
    if (kind === "candidate_changed") writeFileSync(join(f.candidate, "feature.txt"), "uncommitted");
    if (kind === "candidate_branch") git(["switch", "-c", "foreign-candidate"], f.candidate);
    if (kind === "base_branch") git(["switch", "-c", "foreign-base"], f.base);
    if (kind === "artifact_changed") writeFileSync(proof.artifact.path, "tampered");
    if (kind === "proof_changed") { const path = join(f.proofs, `${proof.proofId}.json`); const value = JSON.parse(readFileSync(path, "utf8")); value.gates[0].exitCode = 99; writeFileSync(path, JSON.stringify(value)); }
    if (kind === "expired") f.behavior.now = Date.parse(proof.expiresAt);
    if (kind === "policy_changed") f.behavior.policyChanged = true;
    if (kind === "cancelled_job") { const job = await f.read(); await f.service.cancel(ann, { jobId: job.jobId, commandId: "stop", expectedRevision: job.revision }); await f.uow.commit(); }
    await expect(f.adapter.promote(f.fence)).rejects.toThrow();
    expect(git(["rev-parse", "HEAD"], f.base)).toBe(before);
  }, 60000);
  test.each(["failGate", "rejectReview", "corruptReview", "throwReview"] as const)("%s blocks final proof and keeps the base unchanged", async flag => {
    const f = await fixture(); f.behavior[flag] = true; const before = git(["rev-parse", "HEAD"], f.base);
    await expect(f.adapter.prove()).rejects.toThrow();
    expect((await f.read()).phase).toBe(P.Blocked); expect(git(["rev-parse", "HEAD"], f.base)).toBe(before);
  }, 60000);
  test("an advanced base invalidates proof, reruns final gates/review and integrates both histories", async () => {
    const f = await fixture(); const first = await f.adapter.prove();
    writeFileSync(join(f.base, "base.txt"), "advanced\n"); runGit(["add", "."], f.base); runGit(["commit", "-qm", "advance"], f.base);
    const advanced = git(["rev-parse", "HEAD"], f.base);
    expect(await f.adapter.promote(f.fence)).toMatchObject({ phase: P.Integrating, attempt: 2 });
    await f.fence.release(); const fresh = await f.acquire(); const second = await f.adapter.prove();
    expect(second.proofId).not.toBe(first.proofId); expect(second.baseSha).toBe(advanced);
    expect(f.counts()).toEqual({ gateRuns: 2, reviews: 2 });
    await f.adapter.promote(fresh); expect(readFileSync(join(f.base, "feature.txt"), "utf8")).toBe("candidate\n");
    expect(readFileSync(join(f.base, "base.txt"), "utf8")).toBe("advanced\n");
  }, 60000);
  test("trial conflict retains the trial and leaves the actual base untouched", async () => {
    const f = await fixture(); writeFileSync(join(f.base, "feature.txt"), "conflicting base\n"); runGit(["add", "."], f.base); runGit(["commit", "-qm", "conflict"], f.base);
    const before = git(["rev-parse", "HEAD"], f.base);
    await expect(f.adapter.prove()).rejects.toMatchObject({ code: "integration_merge_conflicted" });
    expect(git(["rev-parse", "HEAD"], f.base)).toBe(before);
    expect(existsSync(join(f.trials, `${f.job.jobId}-1`, "candidate", "feature.txt"))).toBe(true);
  }, 60000);
  test.each(["before_ff", "after_ff"])("%s crash reconciles the observed result instead of repeating FF", async crash => {
    const f = await fixture(); const proof = await f.adapter.prove(); f.behavior.interrupt = crash;
    await expect(f.adapter.promote(f.fence)).rejects.toThrow(); expect((await f.read()).phase).toBe(P.Promoting);
    await f.fence.release(); const recovery = await f.acquire(); const result = await f.adapter.reconcileSource(recovery);
    expect(result.phase).toBe(crash === "after_ff" ? P.Handoff : P.Blocked);
    expect(git(["rev-parse", "HEAD"], f.base)).toBe(crash === "after_ff" ? proof.mergeSha : proof.baseSha);
    if (crash === "before_ff") {
      const retry = await f.service.retry(ann, { jobId: f.job.jobId, commandId: "retry", expectedRevision: result.revision }); await f.uow.commit();
      expect(retry).toMatchObject({ phase: P.Integrating, attempt: 2 }); expect("proof" in retry).toBe(false);
    }
  }, 60000);
  test.each(["cancel_before_ff", "cancel_after_ff"])("%s verifies source outcome before terminal cancellation", async interruption => {
    const f = await fixture(); const proof = await f.adapter.prove(); f.behavior.interrupt = interruption;
    await expect(f.adapter.promote(f.fence)).rejects.toThrow();
    expect(await f.read()).toMatchObject({ phase: P.Cancelling, checkpoint: { phase: P.Promoting } });
    await f.fence.release(); const recovery = await f.acquire();
    expect(await f.adapter.reconcileSource(recovery)).toMatchObject({ phase: P.Cancelled, sourceMerged: interruption === "cancel_after_ff" });
    expect(git(["rev-parse", "HEAD"], f.base)).toBe(interruption === "cancel_after_ff" ? proof.mergeSha : proof.baseSha);
  }, 60000);
  test("missing native stop receipt cannot be replaced by an apparently merged Git graph", async () => {
    const f = await fixture(); await f.adapter.prove(); f.behavior.interrupt = "after_ff";
    await expect(f.adapter.promote(f.fence)).rejects.toThrow();
    const job = await f.read(); if (job.phase !== P.Promoting) throw Error();
    const scope = JSON.parse(readFileSync(join(f.deployment, "source-effects", `${job.sourceIntentId}.source.json`), "utf8"));
    rmSync(join(f.deployment, "source-effects", `${scope.operation.operationId}.json`));
    await f.fence.release(); const recovery = await f.acquire();
    expect(await f.adapter.reconcileSource(recovery)).toMatchObject({ phase: P.RecoveryRequired, sourceMerged: null });
  }, 60000);
  test("source preparation resolves reviewed Git after a minimal-environment startup miss", async () => {
    const f = await fixture(), proof = await f.adapter.prove(), job = await f.read();
    await f.fence.release();
    const program = Bun.which("git")!, spec = join(f.root, "source-prepare.json");
    writeFileSync(spec, JSON.stringify({ binary, deployment: f.deployment, gitPath: dirname(program), gitProgram: program, job, proof }));
    const operationId = randomUUID(), owner = selfEditProcessIdentity();
    publishSwapFile(join(f.root, `${operationId}.intent.json`), JSON.stringify({ operationId, jobName: `Local\\selfedit-${operationId}`, jobId: job.jobId, attempt: job.attempt, sessionId: job.sessionId, owner }));
    let output = "";
    const receipt = await runSelfEditOwnedProcess({ owner, jobId: job.jobId, attempt: job.attempt, sessionId: job.sessionId, operationId,
      executable: process.execPath, arguments: ["--no-install", "--no-env-file", resolve("tests/scripts/fixtures/SourceGitPrepare.ts"), spec],
      cwd: f.root, environment: { SystemRoot: process.env["SystemRoot"]! }, timeoutMs: 20000, signal: AbortSignal.timeout(30000), receiptPath: join(f.root, `${operationId}.json`), receive: (chunk, stream) => { if (stream === "stdout") output += chunk.toString(); } });
    expect(receipt).toMatchObject({ exitCode: 0, activeProcesses: 0, timedOut: false });
    expect(JSON.parse(output)).toEqual({ exactGit: true, abandoned: true });
    expect(git(["rev-parse", "HEAD"], f.base)).toBe(proof.baseSha);
  }, 60000);
  test("actual controller death during native Git checkout stops consumers before graph reconciliation", async () => {
    const f = await fixture(3000);
    const adapter = new SelfEditIntegrationAdapter({ ...f.ports, policy: () => ({ protectedPaths: [], maxUsd: 0, autoApprove: { enabled: true, maxFiles: 5000, maxInsertions: 10000, allowedPaths: ["bulk/", "base", "feature", ".gitignore"] } }) });
    const proof = await adapter.prove(); const job = await f.read();
    await f.fence.release();
    const ready = join(f.root, "source-ready.json"), done = join(f.root, "source-done"), spec = join(f.root, "source-controller.json");
    writeFileSync(spec, JSON.stringify({ binary, deployment: f.deployment, ready, done, job, proof }));
    const child = Bun.spawn([process.execPath, "--no-env-file", resolve("tests/scripts/fixtures/SourceGitController.ts"), spec], { stdin: "pipe", stdout: "ignore", stderr: "ignore" });
    try {
      await until(() => existsSync(ready) || child.exitCode !== null, 30000);
      if (!existsSync(ready)) throw new Error("source controller failed before handoff");
      const prepared = JSON.parse(readFileSync(ready, "utf8"));
      const promoting = await f.ports.apply({ kind: E.PromotionAuthorized, payload: { leaseGeneration: prepared.lease.generation, leaseReceiptId: prepared.lease.receiptId, sourceIntentId: prepared.sourceIntentId },
        eventId: randomUUID(), jobId: job.jobId, attempt: job.attempt, expectedRevision: job.revision, leaseGeneration: job.leaseGeneration, occurredAt: new Date().toISOString() });
      child.stdin.write(`${JSON.stringify(promoting)}\n`); await child.stdin.flush();
      await until(() => existsSync(join(f.base, "bulk", "000000.txt")) || child.exitCode !== null, 30000);
      expect(existsSync(join(f.base, "bulk", "000000.txt"))).toBe(true);
      expect(existsSync(done)).toBe(false);
      child.kill(); await child.exited;
      let recovered: NativePromotionFence | undefined;
      await until(async () => { try { recovered = await f.acquire(); return true; } catch { return false; } }, 15000);
      const source = new SelfEditSourceGit(f.deployment);
      await until(() => source.observe(prepared.sourceIntentId, promoting) === "stopped", 20000);
      const before = git(["rev-parse", "HEAD"], f.base);
      const result = await adapter.reconcileSource(recovered!);
      expect(([P.RecoveryRequired, P.Handoff, P.Blocked] as readonly string[]).includes(result.phase)).toBe(true);
      if (git(["status", "--porcelain"], f.base)) expect(result).toMatchObject({ phase: P.RecoveryRequired, sourceMerged: null });
      expect(git(["rev-parse", "HEAD"], f.base)).toBe(before);
    } finally { if (child.exitCode === null) child.kill(); await child.exited; }
  }, 150000);
  test("unknown foreign ref after an intent keeps source outcome uncertain and requires recovery", async () => {
    const f = await fixture(); await f.adapter.prove(); f.behavior.interrupt = "before_ff";
    await expect(f.adapter.promote(f.fence)).rejects.toThrow();
    runGit(["commit", "--allow-empty", "-qm", "foreign editor"], f.base);
    await f.fence.release(); const next = await f.acquire();
    expect(await f.adapter.reconcileSource(next)).toMatchObject({ phase: P.RecoveryRequired, sourceMerged: null });
  }, 60000);
  test("repository-selected merge driver is refused before executable callback", async () => {
    const f = await fixture(); const sentinel = join(f.root, "driver-ran");
    runGit(["config", "merge.fixture.driver", `"${process.execPath.replaceAll("\\", "/")}" --no-env-file -e "require('node:fs').writeFileSync('driver-ran','bad')"`], f.base);
    await expect(f.adapter.prove()).rejects.toMatchObject({ code: "integration_external_merge_driver" });
    expect(existsSync(sentinel)).toBe(false); expect(git(["rev-parse", "HEAD"], f.base)).toBe(f.job.target.capturedBaseSha);
  }, 60000);
  test("short child reservation uses the real private kernel owner without taking the deployment lease", async () => {
    const f = await fixture(); const root = join(f.root, "job-state"); mkdirSync(root);
    const identity = { jobId: f.job.jobId, attempt: 1, deploymentId: f.job.target.deploymentId };
    const release = await reserveSelfEditChild(binary, root, identity);
    try { await expect(reserveSelfEditChild(binary, root, identity)).rejects.toThrow(); await f.fence.assert(identity); }
    finally { await release(); }
    const next = await reserveSelfEditChild(binary, root, identity); await next();
  }, 60000);
  test("candidate gate failure records the owning blocked checkpoint", async () => {
    const f = await fixture(); const job = await f.read(); if (job.phase !== P.Integrating) throw Error();
    const { candidate, ...identity } = job;
    await f.uow.selfEditJobs.update({ ...identity, phase: P.Verifying, revision: job.revision + 1, candidate: { workspace: candidate.workspace, candidateSha: candidate.candidateSha, builder: candidate.builder } }, job.revision);
    await f.uow.commit(); f.behavior.failGate = true;
    await expect(f.adapter.verifyCandidate()).rejects.toMatchObject({ code: "integration_gate_failed" });
    expect(await f.read()).toMatchObject({ phase: P.Blocked, checkpoint: { phase: P.Verifying }, retry: { kind: "reconciliation_required" } });
  }, 60000);
  test("policy mutation while approval waits cannot rebind the approved proof", async () => {
    const f = await fixture(); const policy = f.ports.policy(); policy.autoApprove.enabled = false;
    const approvedDigest = createHash("sha256").update(JSON.stringify(policy)).digest("hex");
    const adapter = new SelfEditIntegrationAdapter({ ...f.ports, policy: () => policy, approval: {
      publish: async () => { policy.autoApprove.enabled = true; }, wait: async () => "approve",
    } });
    const proof = await adapter.prove();
    expect(proof.policyDigest).toBe(approvedDigest);
    await expect(adapter.promote(f.fence)).rejects.toMatchObject({ code: "integration_stale_proof" });
    expect(git(["rev-parse", "HEAD"], f.base)).toBe(f.job.target.capturedBaseSha);
  }, 60000);
  test("gate context mutation cannot change the held canonical scope", async () => {
    const f = await fixture();
    const adapter = new SelfEditIntegrationAdapter({ ...f.ports, run: async (command, context) => {
      (context.job.target as { baseRef: string }).baseRef = "refs/heads/foreign";
      (context.job.authorization.commands as unknown[]).length = 0;
      return f.ports.run(command, context);
    } });
    const proof = await adapter.prove();
    expect(proof.commandDigest).toBe(createHash("sha256").update(JSON.stringify(f.job.authorization.commands)).digest("hex"));
    expect((await adapter.promote(f.fence)).phase).toBe(P.Handoff);
  }, 60000);
  test.each(["accepted", "findings", "missing"])("candidate report %s drives only its verified outcome", async outcome => {
    const f = await fixture(); const job = await f.read(); if (job.phase !== P.Integrating) throw Error();
    const { candidate, ...identity } = job; const { reviewer, ...unreviewed } = candidate;
    await f.uow.selfEditJobs.update({ ...identity, phase: P.Reviewing, revision: job.revision + 1, candidate: unreviewed, reviewer: { state: "bound", binding: reviewer } }, job.revision);
    await f.uow.commit();
    const child = { jobId: job.jobId, attempt: job.attempt, childSessionId: reviewer.childSessionId, workspaceId: candidate.workspace.workspaceId,
      candidateSha: candidate.candidateSha, sourceMerged: false as const, role: "reviewer" as const, executionMode: "trusted_same_user" as const,
      output: outcome === "missing" ? "{}" : JSON.stringify({ job_id: job.jobId, attempt: job.attempt, candidate_sha: candidate.candidateSha, accepted: outcome === "accepted", unresolved_findings: outcome === "findings" ? 1 : 0 }) };
    if (outcome === "missing") await expect(f.adapter.acceptCandidateReview(child)).rejects.toThrow();
    else await f.adapter.acceptCandidateReview(child);
    expect((await f.read()).phase).toBe(outcome === "accepted" ? P.Integrating : outcome === "findings" ? P.Editing : P.Blocked);
  }, 60000);
});
