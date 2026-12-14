import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AiCallerKind, SelfEditParentPolicyState as PS, SelfEditPhase as P, type SelfEditJob } from "@agent-harness/core";
import type { MikroSessionUnitOfWork } from "@agent-harness/storage/orm/mikro/UnitOfWork";
import { EventType } from "@agent-harness/event-bus";
import { commitSelfEditSupervisorResult, commitSelfEditSupervisorRecovery, type SelfEditSupervisorCatchUp } from "../../scripts/selfedit/Reconcile";
import { SupervisorJournal } from "../../scripts/selfedit/SupervisorJournal";
import { SelfEditSupervisor } from "../../scripts/selfedit/Supervisor";
import { SupervisorEffectKind as K, SupervisorResultKind as R, type SupervisorEffectKind } from "../../scripts/selfedit/SupervisorContract";
import { openTestStore } from "../event-bus/StoreSupport";
import { seedSession } from "../db/support";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
async function fixture(rollback = false, unknown = false) {
  const root = mkdtempSync(join(tmpdir(), "s7-catchup-"));
  const store = await openTestStore();
  const uow = await store.storage.unitOfWork() as MikroSessionUnitOfWork;
  cleanup.push(async () => { await uow.rollback(); await store.close(); rmSync(root, { recursive: true, force: true }); });
  const { session } = await seedSession(uow);
  const binding = { childSessionId: "builder", childTurnId: "turn", parentTurnId: "parent", parentCallId: "call", projectId: "p", workspaceId: "w", issueId: "i" };
  const job: SelfEditJob = { jobId: "job", requestId: "request", tenant: "default", callerId: "ann", sessionId: session.id, issueId: "i",
    callerKind: AiCallerKind.User, parentPolicy: { state: PS.Captured, parentTurnId: binding.parentTurnId, startAttempt: 1, policyDigest: "f".repeat(64) },
    attempt: 1, revision: 0, leaseGeneration: 3, leaseReceiptId: "kernel-owner", appliedEventIds: [], deadline: new Date(Date.now() + 60000).toISOString(),
    target: { repoIdentity: "private-repo-canary", baseCheckout: "private-base-canary", baseRef: "refs/heads/main", capturedBaseSha: "a".repeat(40), deploymentId: "deployment", deployedBuildId: "old" },
    authorization: { executionMode: "trusted_same_user", commands: [{ purpose: "gate", argv: ["bun", "test"], timeoutMs: 10000 }], worktree: true, envCopy: false, localMerge: true, restart: true },
    phase: P.Handoff, source: { workspace: { workspaceId: "w", rootPath: "private-candidate-canary", branch: "candidate", receiptId: "prepared" },
      candidateSha: "b".repeat(40), builder: binding, reviewer: { ...binding, childSessionId: "reviewer" }, integrationBaseSha: "a".repeat(40), mergeSha: "c".repeat(40), treeSha: "d".repeat(40),
      trialWorkspace: { workspaceId: "trial", rootPath: "private-trial-canary", branch: null, receiptId: "trial" }, finalReviewer: { ...binding, childSessionId: "final-reviewer", workspaceId: "trial" },
      proofId: "proof", reviewId: "review", artifactDigest: "e".repeat(64), expiresAt: new Date(Date.now() + 60000).toISOString(), sourceIntentId: "source-intent", sourceMergeReceiptId: "ff" } };
  await uow.selfEditJobs.add(job); await uow.commit();
  const journal = new SupervisorJournal(join(root, "journal"), () => undefined);
  const process = { pid: 12345, createdAt: "123456789" };
  const request = { deploymentId: "deployment", jobId: job.jobId, attempt: 1, leaseGeneration: 3, requestId: "accept", deadline: Date.parse(job.deadline), artifactDigest: "e".repeat(64), credentialRef: "private-credential-canary" };
  const supervisor = new SelfEditSupervisor(journal, { pid: 999, createdAt: "987654321" }, { now: Date.now, assertLease: () => undefined,
    execute: async (_request, effect) => unknown ? { kind: R.Unknown } : rollback && effect.kind === K.Drain ? { kind: R.Absent } : { kind: R.Applied, process }, reconcile: async () => ({ kind: R.Unknown }) });
  const accepted = supervisor.accept(request);
  const effects: SupervisorEffectKind[] = rollback ? [K.Drain, K.Rollback] : [K.Drain, K.StopOld, K.Snapshot, K.Activate, K.StartNew, K.Check];
  const run = async (kind: SupervisorEffectKind) => supervisor.run({ identity: { deploymentId: request.deploymentId, jobId: request.jobId, attempt: request.attempt, leaseGeneration: request.leaseGeneration }, kind, effectId: kind, deadline: Date.now() + 5000 });
  let assertions = 0;
  const input: SelfEditSupervisorCatchUp = { tenant: "default", jobId: job.jobId, journal, unitOfWork: async () => uow,
    acceptance: { supervisorReceiptId: accepted.receiptId, connectionRef: "private-connection-canary", generation: 7, sessionId: session.id, cursor: 15, process },
    assertAcceptance: async () => { assertions++; } };
  return { job, uow, input, run, effects, assertions: () => assertions };
}
test.each([false, true])("durable supervisor result catches up once with runtime rollback=%s", async rollback => {
  const f = await fixture(rollback);
  for (const kind of f.effects) await f.run(kind);
  const result = await commitSelfEditSupervisorResult(f.input);
  expect(result.phase).toBe(rollback ? P.RolledBack : P.Completed);
  expect(await commitSelfEditSupervisorResult(f.input)).toEqual(result);
  const events = await f.uow.eventLog.read(0, 100, [EventType.SelfEditJobChanged]); await f.uow.commit();
  expect(events).toHaveLength(rollback ? 4 : 5);
  expect(JSON.stringify(events)).not.toContain("canary");
});
test("uncertain external ownership records recovery without claiming rollback", async () => {
  const f = await fixture(false, true); await f.run(K.Drain);
  const input = { ...f.input, assertOwner: async () => undefined };
  const result = await commitSelfEditSupervisorRecovery(input);
  expect(result).toMatchObject({ phase: P.RecoveryRequired, sourceMerged: true });
  expect(await commitSelfEditSupervisorRecovery(input)).toEqual(result);
});
test.each(["incomplete", "wrong_session", "wrong_process", "lost_owner_before_commit"])("%s never publishes partial catch-up", async fault => {
  const f = await fixture();
  for (const kind of fault === "incomplete" ? [K.Drain] : f.effects) await f.run(kind);
  if (fault === "wrong_session") f.input.acceptance.sessionId = "foreign";
  if (fault === "wrong_process") f.input.acceptance.process.createdAt = "999";
  if (fault === "lost_owner_before_commit") {
    let reads = 0; f.input.assertAcceptance = async () => { if (++reads === 2) throw new Error("lease_lost"); };
  }
  await expect(commitSelfEditSupervisorResult(f.input)).rejects.toThrow();
  expect((await f.uow.selfEditJobs.get("default", f.job.jobId))?.phase).toBe(P.Handoff);
  const events = await f.uow.eventLog.read(0, 100, [EventType.SelfEditJobChanged]); await f.uow.commit();
  expect(events).toHaveLength(1);
});
