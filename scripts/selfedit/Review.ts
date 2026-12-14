import { z } from "zod";
import { SelfEditRunRole, type SelfEditChildRunReceipt } from "@agent-harness/sessions/selfedit/Runs";
import type { IntegrationPins, IntegrationReview } from "./Integrate";
import { randomUUID } from "node:crypto";

const sha = z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/);
const candidate = z.strictObject({ job_id: z.string().min(1).max(128), attempt: z.number().int().positive(), candidate_sha: sha,
  accepted: z.boolean(), unresolved_findings: z.number().int().min(0).max(1000) });
const final = candidate.extend({ base_sha: sha, merge_sha: sha, tree_sha: sha, artifact_digest: z.string().regex(/^[a-f0-9]{64}$/) });
function parse<T>(output: string, schema: z.ZodType<T>): T {
  try {
    if (Buffer.byteLength(output, "utf8") > 16384) throw new Error();
    return schema.parse(JSON.parse(output));
  } catch { throw new Error("self_edit_review_report_invalid"); }
}
function identity(receipt: SelfEditChildRunReceipt, expected: { jobId: string; attempt: number }, commitSha: string): void {
  if (receipt.role !== SelfEditRunRole.Reviewer || receipt.jobId !== expected.jobId || receipt.attempt !== expected.attempt || receipt.candidateSha !== commitSha || receipt.sourceMerged !== false ||
    !/^[A-Za-z0-9_.:-]{1,128}$/.test(receipt.childSessionId)) throw new Error("self_edit_review_report_stale");
}
/** A completed child is not an implicit accepting review. Its explicit bounded report must name the exact current input. */
export function candidateReviewReport(receipt: SelfEditChildRunReceipt, expected: { jobId: string; attempt: number; candidateSha: string }) {
  const report = parse(receipt.output, candidate);
  identity(receipt, expected, expected.candidateSha);
  if (report.job_id !== expected.jobId || report.attempt !== expected.attempt || report.candidate_sha !== expected.candidateSha || report.accepted && report.unresolved_findings !== 0) throw new Error("self_edit_review_report_stale");
  return { candidateSha: report.candidate_sha, reviewerSessionId: receipt.childSessionId, accepted: report.accepted, unresolvedFindings: report.unresolved_findings };
}
/** Every final pin is supplied explicitly by the reviewer; no missing field is filled in as an acceptance. */
export function finalReviewReport(receipt: SelfEditChildRunReceipt, expected: IntegrationPins): IntegrationReview {
  const report = parse(receipt.output, final);
  identity(receipt, expected, expected.mergeSha);
  if (report.job_id !== expected.jobId || report.attempt !== expected.attempt || report.base_sha !== expected.baseSha || report.merge_sha !== expected.mergeSha || report.tree_sha !== expected.treeSha ||
    report.artifact_digest !== expected.artifactDigest || report.candidate_sha !== expected.candidateSha || report.accepted && report.unresolved_findings !== 0) throw new Error("self_edit_review_report_stale");
  return { ...expected, receiptId: randomUUID(), reviewerSessionId: receipt.childSessionId, accepted: report.accepted, unresolvedFindings: report.unresolved_findings };
}
