import { describe, expect, test } from "bun:test";
import { AiCallerKind, SelfEditParentPolicyState as PS, selfEditCallerOf, selfEditJobSchema } from "@agent-harness/core";
import { nextSelfEditState, selfEditSourceMerged, SelfEditChildState as C, SelfEditEventKind as E, SelfEditPhase as P, type SelfEditJob, type SelfEditFact, type SelfEditEvent, type SelfEditChildBinding } from "@agent-harness/core/selfedit/State";
export const initial = (): SelfEditJob => ({ jobId: "j", requestId: "r", tenant: "default", callerId: "ann", sessionId: "s", issueId: "issue",
  callerKind: AiCallerKind.User, parentPolicy: { state: PS.Uncaptured },
  target: { repoIdentity: "repo", baseCheckout: "/base", baseRef: "refs/heads/main", capturedBaseSha: "a".repeat(40), deploymentId: "d", deployedBuildId: "old" },
  authorization: { executionMode: "trusted_same_user" as const, commands: [{ purpose: "gate" as const, argv: ["bun", "--no-env-file", "test"], timeoutMs: 60000 }], worktree: true, envCopy: false, localMerge: true, restart: true }, deadline: "2099-01-01T00:00:00.000Z",
  attempt: 1, revision: 0, leaseGeneration: 0, leaseReceiptId: null, appliedEventIds: [], phase: P.Requested });
export function event(job: SelfEditJob, fact: SelfEditFact, eventId = `e${job.revision}`): SelfEditEvent {
  return { ...fact, eventId, jobId: job.jobId, attempt: job.attempt, expectedRevision: job.revision, leaseGeneration: job.leaseGeneration, occurredAt: "2026-12-13T23:00:00.000Z" };
}
const workspace = { workspaceId: "w", rootPath: "/job", branch: "job", receiptId: "receipt" };
const binding: SelfEditChildBinding = { childSessionId: "builder", childTurnId: "child-turn", parentTurnId: "parent-turn", parentCallId: "parent-call", projectId: "project", workspaceId: "w", issueId: "issue" };
const policyPin = { parentTurnId: binding.parentTurnId, startAttempt: 1, policyDigest: "f".repeat(64) };
function capturePolicy(job: SelfEditJob): SelfEditJob {
  const result = nextSelfEditState(job, event(job, { kind: E.ParentPolicyCaptured, payload: policyPin }, `policy:${job.revision}`));
  if (!result.accepted) throw Error(result.reason); return result.job;
}
const path: SelfEditFact[] = [
  { kind: E.RequestValidated, payload: { reservationId: "res" } }, { kind: E.WorkspaceReady, payload: { workspace } },
  { kind: E.CandidateCommitted, payload: { candidateSha: "b".repeat(40) } }, { kind: E.GatesPassed, payload: {} },
  { kind: E.ReviewAccepted, payload: {} }, { kind: E.IntegrationCommitted, payload: { integrationBaseSha: "a".repeat(40), mergeSha: "c".repeat(40), treeSha: "d".repeat(40), trialWorkspace: { workspaceId: "trial", rootPath: "/trial", branch: null, receiptId: "trial-receipt" } } },
  { kind: E.FinalProofAccepted, payload: { proofId: "proof", reviewId: "review", artifactDigest: "sha256:d", expiresAt: "2099-01-01T00:00:00.000Z" } },
  { kind: E.PromotionAuthorized, payload: { leaseGeneration: 1, leaseReceiptId: "lease", sourceIntentId: "source-intent" } }, { kind: E.BaseFastForwarded, payload: { sourceMergeReceiptId: "merged" } },
  { kind: E.SupervisorAccepted, payload: { supervisorReceiptId: "supervised" } }, { kind: E.OldExitAndSnapshotVerified, payload: {} },
  { kind: E.NewEngineStarted, payload: {} }, { kind: E.HealthAndRebindAccepted, payload: { resultReceiptId: "healthy" } },
];
function bindFor(job: SelfEditJob, fact: SelfEditFact | undefined): SelfEditJob {
  const kind = fact?.kind === E.CandidateCommitted ? E.BuilderBound : fact?.kind === E.ReviewAccepted || fact?.kind === E.FinalProofAccepted ? E.ReviewerBound : null;
  if (!kind) return job;
  if (job.parentPolicy.state === PS.Uncaptured) job = capturePolicy(job);
  const final = fact?.kind === E.FinalProofAccepted;
  const r = nextSelfEditState(job, event(job, { kind, payload: { ...binding, childTurnId: kind === E.BuilderBound ? binding.childTurnId : `${final ? "final" : "reviewer"}-turn-${job.attempt}`, childSessionId: final ? "final-reviewer" : kind === E.BuilderBound ? "builder" : "reviewer", workspaceId: final ? "trial" : binding.workspaceId } }, `bind:${job.revision}`));
  if (!r.accepted) throw Error(r.reason); return r.job;
}
export function advance(count: number, bindNext = true, seed = initial()): SelfEditJob {
  let job = seed;
  for (const fact of path.slice(0, count)) { job = bindFor(job, fact); const r = nextSelfEditState(job, event(job, fact)); if (!r.accepted) throw new Error(r.reason); job = r.job; }
  return bindNext ? bindFor(job, path[count]) : job;
}
describe("canonical self-edit projection", () => {
  test.each(Array.from({ length: 14 }, (_, index) => index))("decodes the owning reducer's checkpoint %i exactly", index => {
    const job = advance(index); expect(selfEditJobSchema.parse(JSON.parse(JSON.stringify(job)))).toEqual(job);
  });
  test.each(["blocked", "cancelling", "cancelled", "rolling_back", "rolled_back", "recovery_required", "retry_ready"])("decodes reducer-derived %s state", kind => {
    let job = kind.startsWith("roll") || kind === "recovery_required" ? advance(11) : kind === "retry_ready" ? advance(2) : initial();
    const apply = (fact: SelfEditFact) => { const result = nextSelfEditState(job, event(job, fact)); if (!result.accepted) throw new Error(result.reason); job = result.job; };
    if (kind.startsWith("roll") || kind === "recovery_required") {
      apply({ kind: E.StepFailed, payload: { failureCode: "health_failed" } });
      if (kind === "rolled_back" || kind === "recovery_required") apply({ kind: kind === "rolled_back" ? E.OldHealthAndRebindAccepted : E.RollbackFailed, payload: { resultReceiptId: "result" } });
    } else if (kind === "cancelling" || kind === "cancelled") {
      apply({ kind: E.CancelRequested, payload: {} });
      if (kind === "cancelled") apply({ kind: E.CancellationVerified, payload: { sourceMerged: false, resultReceiptId: "cleanup" } });
    } else {
      apply({ kind: E.StepFailed, payload: { failureCode: "capture_failed" } });
      if (kind === "retry_ready") apply({ kind: E.EffectsReconciled, payload: { receiptId: "stopped" } });
    }
    expect(selfEditJobSchema.parse(job)).toEqual(job);
  });
  test("missing legacy usage history stays absent and explicit history survives without fabricated associations", () => {
    const legacy = selfEditJobSchema.parse(initial()); expect(Object.hasOwn(legacy, "usageProvenance")).toBe(false);
    const current = { ...initial(), usageProvenance: { parents: [], children: [] } }; expect(selfEditJobSchema.parse(current)).toEqual(current);
  });
  test.each(["unknown_field", "wrong_state_data", "missing_issue", "missing_caller", "trimmed_identity", "trimmed_path", "null_history", "invalid_policy", "unknown_checkpoint"])("refuses %s without normalizing canonical state", fault => {
    const job = advance(2); let input: unknown = job;
    if (fault === "unknown_field") input = { ...job, token: "synthetic_canary" };
    if (fault === "wrong_state_data") input = { ...job, phase: P.Handoff };
    if (fault === "missing_issue") { const { issueId, ...missing } = job; void issueId; input = missing; }
    if (fault === "missing_caller") { const { callerKind, ...missing } = job; void callerKind; input = missing; }
    if (fault === "trimmed_identity") input = { ...job, requestId: ` ${job.requestId}` };
    if (fault === "trimmed_path") input = { ...job, target: { ...job.target, repoIdentity: ` ${job.target.repoIdentity}` } };
    if (fault === "null_history") input = { ...job, usageProvenance: null };
    if (fault === "invalid_policy") input = { ...job, parentPolicy: { state: PS.Captured } };
    if (fault === "unknown_checkpoint") input = { ...job, phase: P.Blocked, checkpoint: { phase: P.Completed, sourceMerged: true, resultReceiptId: "not-live" }, failureCode: "fixture", retry: { kind: "reconciliation_required" } };
    expect(selfEditJobSchema.safeParse(input).success).toBe(false);
  });
});

describe("self-edit transitions", () => {
  test.each(Object.values(AiCallerKind))("%s requester and captured policy survive retry without widening", kind => {
    let job = capturePolicy({ ...advance(2, false), callerKind: kind });
    expect(selfEditCallerOf(job)).toEqual({ id: job.callerId, kind, name: null });
    const captured = job.parentPolicy;
    for (const fact of [{ kind: E.StepFailed, payload: { failureCode: "fixture" } }, { kind: E.EffectsReconciled, payload: { receiptId: "stopped" } }, { kind: E.RetryRequested, payload: {} }] satisfies SelfEditFact[]) {
      const next = nextSelfEditState(job, event(job, fact)); if (!next.accepted) throw Error(next.reason); job = next.job;
    }
    expect({ callerId: job.callerId, callerKind: job.callerKind, parentPolicy: job.parentPolicy, attempt: job.attempt }).toEqual({ callerId: "ann", callerKind: kind, parentPolicy: captured, attempt: 2 });
  });
  test("policy capture is once-only, replayable and required before a child binding", () => {
    const job = advance(2, false);
    expect(nextSelfEditState(job, event(job, { kind: E.BuilderBound, payload: binding })).accepted).toBe(false);
    const capture = event(job, { kind: E.ParentPolicyCaptured, payload: policyPin });
    const first = nextSelfEditState(job, capture); if (!first.accepted) throw Error(first.reason);
    expect(nextSelfEditState(first.job, capture)).toEqual({ accepted: true, duplicate: true, job: first.job });
    expect(nextSelfEditState(first.job, event(first.job, { kind: E.ParentPolicyCaptured, payload: { ...policyPin, policyDigest: "e".repeat(64) } })).accepted).toBe(false);
    expect(nextSelfEditState(job, event(job, { kind: E.ParentPolicyCaptured, payload: { ...policyPin, startAttempt: 2 } })).accepted).toBe(false);
  });
  test("an ambiguous legacy caller cannot start effects but can cancel a requested job", () => {
    const job = { ...initial(), callerKind: undefined } as unknown as SelfEditJob;
    expect(() => selfEditCallerOf(job)).toThrow("self_edit_caller_provenance_unavailable");
    expect(nextSelfEditState(job, event(job, path[0]!)).accepted).toBe(false);
    expect(nextSelfEditState(job, event(job, { kind: E.CancelRequested, payload: {} })).accepted).toBe(true);
  });
  test.each(["merged", "unchanged", "unknown"] as const)("cancelled source intent retains observed %s outcome", outcome => {
    const promoting = advance(8);
    const cancelled = nextSelfEditState(promoting, event(promoting, { kind: E.CancelRequested, payload: {} }));
    if (!cancelled.accepted) throw Error();
    const result = nextSelfEditState(cancelled.job, event(cancelled.job, { kind: E.SourceReconciled, payload: { outcome, receiptId: "observed-source", leaseGeneration: 2, leaseReceiptId: "new-kernel-owner" } }));
    expect(result.accepted).toBe(true);
    if (result.accepted) expect(result.job).toMatchObject(outcome === "unknown" ? { phase: P.RecoveryRequired, sourceMerged: null } : { phase: P.Cancelling, checkpoint: { phase: outcome === "merged" ? P.Handoff : P.Integrating } });
  });
  test.each([0, 9, 10, 11, 12])("supervisor ownership recovery accepts only source-merged checkpoints %i", checkpoint => {
    const job = advance(checkpoint);
    const result = nextSelfEditState(job, event(job, { kind: E.SupervisorRecoveryRequired, payload: { resultReceiptId: "supervisor-recovery" } }));
    expect(result.accepted).toBe(checkpoint >= 9);
    if (result.accepted) expect(result.job).toMatchObject({ phase: P.RecoveryRequired, sourceMerged: true });
  });
  test.each(path.map((fact, i) => [i, fact] as const))("checkpoint %i accepts its next verified fact and replay", (i, fact) => {
    const job = advance(i); const e = event(job, fact); const result = nextSelfEditState(job, e);
    expect(result.accepted).toBe(true);
    if (result.accepted) { expect(result.job.revision).toBe(job.revision + 1); expect(nextSelfEditState(result.job, e)).toEqual({ accepted: true, duplicate: true, job: result.job }); }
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
  test.each([
    { payload: { reservationId: "" } }, { payload: { reservationId: "r", token: "canary" } },
    { eventId: "\n" }, { occurredAt: "invalid" }, { attempt: -1 }, { jobId: "" },
  ])("rejects malformed or secret-bearing fact %j", override => {
    const job = initial(); expect(nextSelfEditState(job, { ...event(job, path[0]!), ...override } as never)).toEqual({ accepted: false, reason: "invalid_payload" });
  });
  test("expired proof refuses promotion", () => {
    const job = advance(7); expect(nextSelfEditState(job, { ...event(job, path[7]!), occurredAt: "2099-01-01T00:00:00.000Z" })).toEqual({ accepted: false, reason: "expired" });
  });
  test("review changes discard candidate evidence", () => {
    const job = advance(4); const r = nextSelfEditState(job, event(job, { kind: E.ChangesRequested, payload: {} }));
    expect(r.accepted && r.job.phase).toBe(P.Editing); if (r.accepted) expect("candidate" in r.job).toBe(false);
  });
  test.each([E.OldHealthAndRebindAccepted, E.RollbackFailed] as const)("rollback accepts only its explicit %s receipt", kind => {
    const job = advance(11); const failed = nextSelfEditState(job, event(job, { kind: E.StepFailed, payload: { failureCode: "health_failed" } }));
    if (!failed.accepted) throw Error();
    const result = nextSelfEditState(failed.job, event(failed.job, { kind, payload: { resultReceiptId: "result" } }));
    expect(result.accepted && result.job).toMatchObject({ phase: kind === E.RollbackFailed ? P.RecoveryRequired : P.RolledBack, sourceMerged: true });
  });
  test("cancellation after source merge retains source outcome", () => {
    const job = advance(9); const r = nextSelfEditState(job, event(job, { kind: E.CancelRequested, payload: {} }));
    if (!r.accepted) throw Error(); const cancelled = nextSelfEditState(r.job, event(r.job, { kind: E.CancellationVerified, payload: { resultReceiptId: "cleanup", sourceMerged: true } }));
    expect(cancelled.accepted && cancelled.job).toMatchObject({ phase: P.Cancelled, sourceMerged: true });
  });
  test("promotion persists a higher fencing generation and rejects its old owner's results", () => {
    const promoted = advance(8);
    expect(promoted).toMatchObject({ leaseGeneration: 1, leaseReceiptId: "lease" });
    expect(nextSelfEditState(promoted, { ...event(promoted, path[8]!), leaseGeneration: 0 })).toEqual({ accepted: false, reason: "stale" });
  });
  test.each([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 13])("checkpoint %i refuses a shortcut to completion", i => {
    const job = advance(i); expect(nextSelfEditState(job, event(job, path[12]!)).accepted).toBe(false);
  });
  test.each([false, true])("cancellation reconciles uncertain promotion as sourceMerged %s", sourceMerged => {
    const promoting = advance(8);
    const cancelling = nextSelfEditState(promoting, event(promoting, { kind: E.CancelRequested, payload: {} }));
    if (!cancelling.accepted) throw Error();
    expect(selfEditSourceMerged(cancelling.job)).toBeNull();
    const result = nextSelfEditState(cancelling.job, event(cancelling.job, { kind: E.CancellationVerified, payload: { resultReceiptId: "reconciled", sourceMerged } }));
    expect(result.accepted && selfEditSourceMerged(result.job)).toBe(sourceMerged);
  });
  test.each([2, 4, 6])("checkpoint %i requires child binding before accepting its result", i => {
    const job = advance(i, false); expect(nextSelfEditState(job, event(job, path[i]!)).accepted).toBe(false);
  });
  test.each([
    { workspaceId: "wrong" }, { issueId: "wrong" }, { childSessionId: "s" }, { childSessionId: "" },
  ])("builder binding refuses mismatched identity %j", override => {
    const job = capturePolicy(advance(2, false)); expect(nextSelfEditState(job, event(job, { kind: E.BuilderBound, payload: { ...binding, ...override } })).accepted).toBe(false);
  });
  test("reviewer must be a separate child in the builder project", () => {
    const job = advance(4, false);
    expect(nextSelfEditState(job, event(job, { kind: E.ReviewerBound, payload: binding })).accepted).toBe(false);
    expect(nextSelfEditState(job, event(job, { kind: E.ReviewerBound, payload: { ...binding, childSessionId: "reviewer", projectId: "other" } })).accepted).toBe(false);
  });
  test("cancellation retains bound child identity and refuses a late candidate", () => {
    const job = advance(2); const cancelled = nextSelfEditState(job, event(job, { kind: E.CancelRequested, payload: {} }));
    if (!cancelled.accepted) throw Error();
    expect(cancelled.job).toMatchObject({ checkpoint: { builder: { state: C.Bound, binding } } });
    expect(nextSelfEditState(cancelled.job, event(cancelled.job, path[2]!)).accepted).toBe(false);
  });
  test("binding replay keeps identity, while a second binding fact cannot replace the child", () => {
    const job = capturePolicy(advance(2, false)); const e = event(job, { kind: E.BuilderBound, payload: binding });
    const first = nextSelfEditState(job, e); if (!first.accepted) throw Error();
    expect(nextSelfEditState(first.job, e)).toEqual({ accepted: true, duplicate: true, job: first.job });
    expect(nextSelfEditState(first.job, event(first.job, { kind: E.BuilderBound, payload: { ...binding, childSessionId: "different" } })).accepted).toBe(false);
  });
  test.each([
    [1, P.Preparing], [2, P.Editing], [3, P.Verifying], [4, P.Verifying], [5, P.Integrating], [6, P.Integrating], [7, P.Integrating],
  ] as const)("stopped checkpoint %i retries only after durable reconciliation into %s", (i, phase) => {
    const job = advance(i); const failed = nextSelfEditState(job, event(job, { kind: E.StepFailed, payload: { failureCode: "fixture_failed" } }));
    if (!failed.accepted) throw Error();
    expect(nextSelfEditState(failed.job, event(failed.job, { kind: E.RetryRequested, payload: {} })).accepted).toBe(false);
    const stopped = nextSelfEditState(failed.job, event(failed.job, { kind: E.EffectsReconciled, payload: { receiptId: "stopped-owner" } }));
    if (!stopped.accepted) throw Error();
    const retry = nextSelfEditState(stopped.job, event(stopped.job, { kind: E.RetryRequested, payload: {} }));
    expect(retry.accepted && retry.job).toMatchObject({ phase, attempt: 2, authorization: job.authorization });
    if (retry.accepted) { expect("proof" in retry.job).toBe(false); expect(nextSelfEditState(retry.job, event(job, path[0]!, "late-result")).accepted).toBe(false); }
  });
  test.each(["merged", "unchanged", "unknown"] as const)("source reconciliation records %s with a new fenced owner", outcome => {
    const job = advance(8);
    expect(nextSelfEditState(job, event(job, { kind: E.SourceReconciled, payload: { outcome, receiptId: "observed", leaseGeneration: job.leaseGeneration, leaseReceiptId: "native-owner" } })).accepted).toBe(false);
    const result = nextSelfEditState(job, event(job, { kind: E.SourceReconciled, payload: { outcome, receiptId: "observed", leaseGeneration: job.leaseGeneration + 1, leaseReceiptId: "native-owner" } }));
    expect(result.accepted && result.job.phase).toBe(outcome === "merged" ? P.Handoff : outcome === "unknown" ? P.RecoveryRequired : P.Blocked);
    if (result.accepted && outcome === "unknown") expect(selfEditSourceMerged(result.job)).toBeNull();
  });
  test("a promotion intent cannot be cleared by a generic stopped-effect receipt", () => {
    const job = advance(8); const failed = nextSelfEditState(job, event(job, { kind: E.StepFailed, payload: { failureCode: "uncertain_ff" } }));
    if (!failed.accepted) throw Error();
    expect(nextSelfEditState(failed.job, event(failed.job, { kind: E.EffectsReconciled, payload: { receiptId: "stopped" } })).accepted).toBe(false);
  });
});
