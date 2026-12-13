import { describe, expect, test } from "bun:test";
import { nextSelfEditState, SelfEditEventKind as E, SelfEditPhase as P, type SelfEditJob, type SelfEditFact, type SelfEditEvent } from "@agent-harness/core/selfedit/State";
export const initial = (): SelfEditJob => ({ jobId: "j", requestId: "r", tenant: "default", callerId: "ann", sessionId: "s", issueId: null,
  target: { repoIdentity: "repo", baseCheckout: "/base", baseRef: "refs/heads/main", capturedBaseSha: "a".repeat(40), deploymentId: "d", deployedBuildId: "old" },
  authorization: { worktree: true, envCopy: false, localMerge: true, restart: true }, deadline: "2099-01-01T00:00:00.000Z",
  attempt: 1, revision: 0, leaseGeneration: 0, appliedEventIds: [], phase: P.Requested });
export function event(job: SelfEditJob, fact: SelfEditFact, eventId = `e${job.revision}`): SelfEditEvent {
  return { ...fact, eventId, jobId: job.jobId, attempt: job.attempt, expectedRevision: job.revision, leaseGeneration: job.leaseGeneration };
}
const workspace = { workspaceId: "w", rootPath: "/job", branch: "job", receiptId: "receipt" };
const path: SelfEditFact[] = [
  { kind: E.RequestValidated, payload: { reservationId: "res" } }, { kind: E.WorkspaceReady, payload: { workspace } },
  { kind: E.CandidateCommitted, payload: { candidateSha: "b".repeat(40) } }, { kind: E.GatesPassed, payload: {} },
  { kind: E.ReviewAccepted, payload: {} }, { kind: E.IntegrationCommitted, payload: { integrationBaseSha: "a".repeat(40), mergeSha: "c".repeat(40), treeSha: "d".repeat(40) } },
  { kind: E.FinalProofAccepted, payload: { proofId: "proof", reviewId: "review", artifactDigest: "sha256:d", expiresAt: "2099-01-01T00:00:00.000Z" } },
  { kind: E.PromotionAuthorized, payload: {} }, { kind: E.BaseFastForwarded, payload: { sourceMergeReceiptId: "merged" } },
  { kind: E.SupervisorAccepted, payload: { supervisorReceiptId: "supervised" } }, { kind: E.OldExitAndSnapshotVerified, payload: {} },
  { kind: E.NewEngineStarted, payload: {} }, { kind: E.HealthAndRebindAccepted, payload: { resultReceiptId: "healthy" } },
];
export function advance(count: number): SelfEditJob {
  let job = initial();
  for (const fact of path.slice(0, count)) { const r = nextSelfEditState(job, event(job, fact)); if (!r.accepted) throw new Error(r.reason); job = r.job; }
  return job;
}
describe("self-edit transitions", () => {
  test.each(path.map((fact, i) => [i, fact] as const))("checkpoint %i accepts its next verified fact and replay", (i, fact) => {
    const job = advance(i); const e = event(job, fact); const result = nextSelfEditState(job, e);
    expect(result.accepted).toBe(true);
    if (result.accepted) { expect(result.job.revision).toBe(i + 1); expect(nextSelfEditState(result.job, e)).toEqual({ accepted: true, duplicate: true, job: result.job }); }
  });
  test.each(["attempt", "expectedRevision", "leaseGeneration"] as const)("stale %s refuses without change", field => {
    const job = initial(); const e = event(job, path[0]!); expect(nextSelfEditState(job, { ...e, [field]: e[field] + 1 })).toEqual({ accepted: false, reason: "stale" }); expect(job.revision).toBe(0);
  });
  test("unlisted facts cannot jump to success", () => expect(nextSelfEditState(initial(), event(initial(), path[12]!)).accepted).toBe(false));
  test.each([0, 1, 2, 8, 9, 10, 11])("cancel checkpoint %i uses cleanup or recovery", i => {
    const job = advance(i); const r = nextSelfEditState(job, event(job, { kind: E.CancelRequested, payload: {} }));
    expect(r.accepted && r.job.phase).toBe(i >= 10 ? P.RollingBack : P.Cancelling);
  });
  test("base advancement invalidates proof and retains standing authorization", () => {
    const job = advance(7); const r = nextSelfEditState(job, event(job, { kind: E.BaseAdvanced, payload: {} }));
    expect(r.accepted && r.job).toMatchObject({ phase: P.Integrating, attempt: 2, authorization: job.authorization });
    if (r.accepted) expect("proof" in r.job).toBe(false);
  });
  test("blocked retry invalidates old attempt facts", () => {
    const job = initial(); const r = nextSelfEditState(job, event(job, { kind: E.StepFailed, payload: { failureCode: "capture_failed" } }));
    if (!r.accepted) throw Error();
    const retry = nextSelfEditState(r.job, event(r.job, { kind: E.RetryRequested, payload: {} }));
    expect(retry.accepted && retry.job).toMatchObject({ phase: P.Requested, attempt: 2, authorization: job.authorization });
  });
});
