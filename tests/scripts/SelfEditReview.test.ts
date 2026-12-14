import { expect, test } from "bun:test";
import { candidateReviewReport, finalReviewReport } from "../../scripts/selfedit/Review";
import type { SelfEditChildRunReceipt } from "@agent-harness/sessions/selfedit/Runs";
const pins = { jobId: "job", attempt: 2, candidateSha: "a".repeat(40), baseSha: "b".repeat(40), mergeSha: "c".repeat(40), treeSha: "d".repeat(40), artifactDigest: "e".repeat(64) };
const report = { job_id: pins.jobId, attempt: pins.attempt, candidate_sha: pins.candidateSha, base_sha: pins.baseSha, merge_sha: pins.mergeSha, tree_sha: pins.treeSha, artifact_digest: pins.artifactDigest, accepted: true, unresolved_findings: 0 };
const receipt = (): SelfEditChildRunReceipt => ({ jobId: "job", attempt: 2, childSessionId: "reviewer", workspaceId: "trial", candidateSha: pins.mergeSha, sourceMerged: false, role: "reviewer", executionMode: "trusted_same_user", output: JSON.stringify(report) });
test("final report separately pins original candidate and the actual detached merge observed by its child", () => {
  expect(finalReviewReport(receipt(), pins)).toMatchObject({ ...pins, accepted: true, unresolvedFindings: 0, reviewerSessionId: "reviewer" });
});
test.each(["job_id", "attempt", "candidate_sha", "base_sha", "merge_sha", "tree_sha", "artifact_digest"] as const)("stale final report %s is refused", key => {
  const changed = { ...report, [key]: key === "attempt" ? 1 : key === "job_id" ? "foreign" : "f".repeat(key === "artifact_digest" ? 64 : 40) };
  expect(() => finalReviewReport({ ...receipt(), output: JSON.stringify(changed) }, pins)).toThrow("self_edit_review_report_stale");
});
test.each(["missing", "malformed", "oversized", "unresolved", "builder", "old_attempt"])("%s cannot become an accepting review", fault => {
  let child = receipt();
  if (fault === "missing") child = { ...child, output: "{}" };
  if (fault === "malformed") child = { ...child, output: "not JSON or an accepting review" };
  if (fault === "oversized") child = { ...child, output: " ".repeat(16385) };
  if (fault === "unresolved") child = { ...child, output: JSON.stringify({ ...report, unresolved_findings: 1 }) };
  if (fault === "builder") child = { ...child, role: "builder" };
  if (fault === "old_attempt") child = { ...child, attempt: 1 };
  expect(() => finalReviewReport(child, pins)).toThrow(/self_edit_review_report_/);
});
test("candidate review requires explicit acceptance independently of an empty findings count", () => {
  const output = JSON.stringify({ job_id: "job", attempt: 2, candidate_sha: pins.candidateSha, accepted: false, unresolved_findings: 0 });
  expect(candidateReviewReport({ ...receipt(), candidateSha: pins.candidateSha, output }, pins).accepted).toBe(false);
});
