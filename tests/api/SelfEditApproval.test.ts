import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { SelfEditEventKind as E, type SelfEditFact } from "@agent-harness/core";
import { newIssue } from "@agent-harness/sessions";
import { SelfEditJobsService } from "@agent-harness/sessions/services";
import { EventType } from "@agent-harness/event-bus";
import { HARNESS_PREFIX } from "@agent-harness/protocol";
import { busApprovalChannel } from "../../scripts/selfedit/Approval";
import { ANN, call, cleanup, startServer, type Running } from "./Support";
let running: Running;
beforeAll(async () => { running = await startServer(); });
afterAll(cleanup);
const endpoint = `${HARNESS_PREFIX}/notifications/self-edit-answer`;
async function fixture() {
  const { session } = await running.host.createSession({ caller: ANN });
  const job = await running.host.withEnv(async env => {
    const issue = newIssue({ tenant: "default", projectId: "project", sessionId: session.id, title: "Synthetic scoped proof", createdByKind: "person", createdByRef: ANN.id });
    await env.uow.issues.create(issue);
    const service = new SelfEditJobsService({ uow: env.uow, tenant: "default", access: env.access });
    let job = await service.create(ANN, { requestId: randomUUID(), sessionId: session.id, issueId: issue.id,
      target: { repoIdentity: "repo", baseCheckout: "/base", baseRef: "refs/heads/main", capturedBaseSha: "a".repeat(40), deploymentId: "deployment", deployedBuildId: "old" },
      authorization: { executionMode: "trusted_same_user", commands: [{ purpose: "gate", argv: ["bun", "test"], timeoutMs: 10000 }], worktree: true, envCopy: true, localMerge: true, restart: true }, deadline: "2099-01-01T00:00:00.000Z" });
    const binding = { childSessionId: "builder", childTurnId: "child-turn", parentTurnId: "parent-turn", parentCallId: "call", projectId: "project", workspaceId: "w", issueId: issue.id };
    const facts: SelfEditFact[] = [
      { kind: E.RequestValidated, payload: { reservationId: "prepared" } },
      { kind: E.WorkspaceReady, payload: { workspace: { workspaceId: "w", rootPath: "/candidate", branch: "candidate", receiptId: "workspace" } } },
      { kind: E.ParentPolicyCaptured, payload: { parentTurnId: binding.parentTurnId, startAttempt: 1, policyDigest: "f".repeat(64) } },
      { kind: E.BuilderBound, payload: binding }, { kind: E.CandidateCommitted, payload: { candidateSha: "b".repeat(40) } },
      { kind: E.GatesPassed, payload: {} }, { kind: E.ReviewerBound, payload: { ...binding, childSessionId: "reviewer" } }, { kind: E.ReviewAccepted, payload: {} },
      { kind: E.IntegrationCommitted, payload: { integrationBaseSha: "a".repeat(40), mergeSha: "c".repeat(40), treeSha: "d".repeat(40), trialWorkspace: { workspaceId: "trial", rootPath: "/trial", branch: null, receiptId: "trial" } } },
      { kind: E.ReviewerBound, payload: { ...binding, childSessionId: "final-reviewer", workspaceId: "trial" } },
    ];
    for (const fact of facts) job = await service.apply({ ...fact, eventId: randomUUID(), jobId: job.jobId, attempt: job.attempt, expectedRevision: job.revision, leaseGeneration: job.leaseGeneration, occurredAt: new Date().toISOString() });
    return job;
  });
  const approvalId = randomUUID(); const bus = await running.host.bus();
  await busApprovalChannel(bus).publish({ approvalId, sha: "c".repeat(40), gates: [], costUsd: 0, protectedTouched: [], diffStat: { files: 1, insertions: 1, deletions: 0 }, reasons: [],
    context: { sessionId: session.id, jobId: job.jobId, attempt: job.attempt, baseSha: "a".repeat(40), candidateSha: "b".repeat(40), mergeSha: "c".repeat(40), treeSha: "d".repeat(40), artifactDigest: "e".repeat(64), policyDigest: "f".repeat(64) } });
  return { job, approvalId, bus };
}
test.each([["agha_bob_secret", 404], ["agha_reader_secret", 403], ["agha_notifier_secret", 403]] as const)("%s cannot answer a private job approval", async (token, status) => {
  const f = await fixture();
  expect((await call(running, "POST", endpoint, { token, body: { approval_id: f.approvalId, decision: "approve" } })).status).toBe(status);
  expect((await f.bus.read([EventType.SelfEditApprovalAnswered], 0, 100)).events.filter(row => row.data.approval_id === f.approvalId)).toHaveLength(0);
});
test("answer append rolls back if publication fails before the host commit", async () => {
  const f = await fixture(); const original = f.bus.publish.bind(f.bus);
  f.bus.publish = async (event, within) => {
    await original(event, within);
    if (event.type === EventType.SelfEditApprovalAnswered) throw new Error("synthetic approval transaction failure");
  };
  try { expect((await call(running, "POST", endpoint, { body: { approval_id: f.approvalId, decision: "approve" } })).status).toBe(500); }
  finally { f.bus.publish = original; }
  expect((await f.bus.read([EventType.SelfEditApprovalAnswered], 0, 100)).events.filter(row => row.data.approval_id === f.approvalId)).toHaveLength(0);
});
test("the authorized operator appends an exact scoped answer in the existing transactional bus", async () => {
  const f = await fixture();
  expect((await call(running, "POST", endpoint, { token: "agha_ops_secret", body: { approval_id: f.approvalId, decision: "approve" } })).status).toBe(200);
  const answered = (await f.bus.read([EventType.SelfEditApprovalAnswered], 0, 100)).events.find(row => row.data.approval_id === f.approvalId)!;
  expect(answered.data).toMatchObject({ session_id: f.job.sessionId, job_id: f.job.jobId, attempt: f.job.attempt, evidence: { merge_sha: "c".repeat(40) } });
});
test("a request from a failed checkpoint cannot authorize a later source effect", async () => {
  const f = await fixture();
  await running.host.withEnv(async env => {
    const service = new SelfEditJobsService({ uow: env.uow, tenant: "default", access: env.access });
    const job = await service.get(ANN, f.job.jobId);
    await service.apply({ kind: E.StepFailed, payload: { failureCode: "fixture_stopped" }, eventId: randomUUID(), jobId: job.jobId, attempt: job.attempt, expectedRevision: job.revision, leaseGeneration: job.leaseGeneration, occurredAt: new Date().toISOString() });
  });
  expect((await call(running, "POST", endpoint, { body: { approval_id: f.approvalId, decision: "approve" } })).status).toBe(409);
});
