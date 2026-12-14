import { expect, test } from "bun:test";
import { SELF_EDIT_USAGE_MAX_PARENTS, SelfEditUsageRole, selfEditUsageProvenanceSchema } from "@agent-harness/core";
import { nextSelfEditState, SelfEditEventKind as E, SelfEditPhase as P, type SelfEditFact, type SelfEditJob } from "@agent-harness/core";
import { initial, event, advance } from "./SelfEdit.test";

const parent = { attempt: 1, parentTurnId: "parent", startAttempt: 1, worker: "worker", process: { pid: 1, createdAt: "1" } };
const binding = { childSessionId: "child", childTurnId: "child-turn", parentTurnId: "parent", parentCallId: "call", projectId: "project", workspaceId: "workspace", issueId: "issue" };
const history = { parents: [parent], children: [{ attempt: 1, role: SelfEditUsageRole.Builder, binding }] };

test("private usage contract keeps parent and child provenance, including final-review role", () => {
  expect(selfEditUsageProvenanceSchema.parse(history)).toEqual(history);
  expect(selfEditUsageProvenanceSchema.safeParse({ ...history, children: [{ attempt: 1, role: SelfEditUsageRole.FinalReviewer, binding }] }).success).toBe(true);
});

function apply(job: SelfEditJob, fact: SelfEditFact): SelfEditJob {
  const next = nextSelfEditState(job, event(job, fact));
  if (!next.accepted) throw Error(next.reason);
  return next.job;
}
const claim = { parentTurnId: "parent-turn", startAttempt: 1, worker: "worker", process: { pid: 1, createdAt: "1" } };
const tracked = () => apply({ ...initial(), usageProvenance: { parents: [], children: [] } }, { kind: E.ParentTurnBound, payload: claim });

test("parent association is once-only, immutable and never inferred for legacy jobs", () => {
  const job = tracked();
  expect(nextSelfEditState(job, event(job, { kind: E.ParentTurnBound, payload: claim }))).toEqual({ accepted: true, duplicate: true, job });
  for (const payload of [{ ...claim, worker: "other" }, { ...claim, process: { ...claim.process, createdAt: "2" } }, { ...claim, parentTurnId: "other" }]) {
    expect(nextSelfEditState(job, event(job, { kind: E.ParentTurnBound, payload })).accepted).toBe(false);
  }
  expect(nextSelfEditState(initial(), event(initial(), { kind: E.ParentTurnBound, payload: claim })).accepted).toBe(false);
  expect(advance(7).usageProvenance).toBeUndefined();
});

test("base advancement retains every child role and associates the held parent without double identity", () => {
  const proof = advance(7, false, tracked());
  expect(proof.usageProvenance?.children.map(child => child.role)).toEqual(Object.values(SelfEditUsageRole));
  const advanced = apply(proof, { kind: E.BaseAdvanced, payload: {} });
  expect(advanced.usageProvenance).toEqual({ parents: [{ attempt: 1, ...claim }, { attempt: 2, ...claim }], children: proof.usageProvenance!.children });
  const blocked = apply(advanced, { kind: E.StepFailed, payload: { failureCode: "fixture" } });
  const stopped = apply(blocked, { kind: E.EffectsReconciled, payload: { receiptId: "stopped" } });
  const retried = apply(stopped, { kind: E.RetryRequested, payload: {} });
  expect(retried.attempt).toBe(3);
  expect(retried.usageProvenance).toEqual(advanced.usageProvenance);
  const rebound = apply(retried, { kind: E.ParentTurnBound, payload: { ...claim, parentTurnId: "retry-parent", startAttempt: 3 } });
  expect(rebound.usageProvenance?.parents.map(value => value.attempt)).toEqual([1, 2, 3]);
});

test("review rejection preserves replaced children and rejects reuse of a charged child identity", () => {
  const reviewing = advance(4, true, tracked());
  const editing = apply(reviewing, { kind: E.ChangesRequested, payload: {} });
  const prior = editing.usageProvenance!.children;
  const replacement = { ...prior[0]!.binding, childSessionId: "replacement", childTurnId: "replacement-turn" };
  const rebound = apply(editing, { kind: E.BuilderBound, payload: replacement });
  expect(rebound.usageProvenance?.children).toEqual([...prior, { attempt: 1, role: SelfEditUsageRole.Builder, binding: replacement }]);
  expect(nextSelfEditState(editing, event(editing, { kind: E.BuilderBound, payload: { ...replacement, childTurnId: prior[1]!.binding.childTurnId } })).accepted).toBe(false);
});

test("repeated base advancement retains old final reviewers and stable held-parent associations", () => {
  let job = advance(7, false, tracked());
  for (let attempt = 2; attempt <= 3; attempt++) {
    if (job.phase !== P.AwaitingPromotion) throw Error("fixture proof missing");
    const proof = job.proof;
    job = apply(job, { kind: E.BaseAdvanced, payload: {} });
    job = apply(job, { kind: E.IntegrationCommitted, payload: { integrationBaseSha: proof.integrationBaseSha, mergeSha: proof.mergeSha, treeSha: proof.treeSha, trialWorkspace: proof.trialWorkspace } });
    job = apply(job, { kind: E.ReviewerBound, payload: { ...proof.finalReviewer, childTurnId: `final-${attempt}` } });
    job = apply(job, { kind: E.FinalProofAccepted, payload: { proofId: `proof-${attempt}`, reviewId: `review-${attempt}`, artifactDigest: proof.artifactDigest, expiresAt: proof.expiresAt } });
  }
  expect(job.usageProvenance?.parents.map(value => value.attempt)).toEqual([1, 2, 3]);
  expect(new Set(job.usageProvenance?.parents.map(value => value.parentTurnId)).size).toBe(1);
  expect(job.usageProvenance?.children.filter(value => value.role === SelfEditUsageRole.FinalReviewer).map(value => value.attempt)).toEqual([1, 2, 3]);
});

test("association bounds refuse a new claim without truncating retained history", () => {
  const job = { ...tracked(), attempt: SELF_EDIT_USAGE_MAX_PARENTS + 1,
    usageProvenance: { parents: Array.from({ length: SELF_EDIT_USAGE_MAX_PARENTS }, (_, index) => ({ attempt: index + 1, ...claim })), children: [] } };
  expect(nextSelfEditState(job, event(job, { kind: E.ParentTurnBound, payload: claim })).accepted).toBe(false);
  expect(job.usageProvenance.parents).toHaveLength(SELF_EDIT_USAGE_MAX_PARENTS);
});

test.each(["legacy", "unknown_field", "missing_birth", "unknown_role", "parent_limit"])("usage schema refuses %s rather than guessing history", kind => {
  let input: unknown = history;
  if (kind === "legacy") input = undefined;
  if (kind === "unknown_field") input = { ...history, costUsd: "0" };
  if (kind === "missing_birth") input = { ...history, parents: [{ ...parent, process: { pid: 1 } }] };
  if (kind === "unknown_role") input = { ...history, children: [{ ...history.children[0], role: "other" }] };
  if (kind === "parent_limit") input = { ...history, parents: Array.from({ length: SELF_EDIT_USAGE_MAX_PARENTS + 1 }, () => parent) };
  expect(selfEditUsageProvenanceSchema.safeParse(input).success).toBe(false);
});
