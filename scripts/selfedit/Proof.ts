/**
 * The proof bundle of a candidate (S3.2, docs/SELF_EDIT.md, "Proof bundle and log review"): what the user (or the policy of S3.4) reads
 * before a promotion. Pure: `buildProof` and `renderProofMarkdown` take their inputs; `writeProof` writes through an injected writer.
 * Protected files do not fail the proof: they are shown as "needs the user".
 */
import type { GoldenReport } from "../Golden";
import { reviewCandidate } from "./LogReview";
import type { ReviewInput } from "./LogReview";
import { protectedTouched } from "./Protected";

export const PROOF_JSON = "proof.json";
export const PROOF_MD = "proof.md";
const PASS = "PASS";

export type ProofGate = { id: string; status: string; seconds: number; reason?: string };
export type DiffStat = { files: number; insertions: number; deletions: number; paths: string[] };
export type Webview2Result = { ok: boolean; consoleErrors: number; results: string[] };
/** The decisions and the deciders of an approval (written to proof.json; wire strings, one home). */
export const ApprovalDecision = { AutoApproved: "auto_approved", Approved: "approved", Rejected: "rejected" } as const;
export type ApprovalDecisionKind = (typeof ApprovalDecision)[keyof typeof ApprovalDecision];
export const ApprovalBy = { Policy: "policy", User: "user", Timeout: "timeout" } as const;
export type ApprovalByKind = (typeof ApprovalBy)[keyof typeof ApprovalBy];
export type Approval = { decision: ApprovalDecisionKind; by: ApprovalByKind; at: string };

export type ProofBundle = {
  sha: string;
  base: string;
  worktree: string;
  createdAt: string;
  gates: ProofGate[];
  golden: { reportMd: string | null; status: string };
  webview2: Webview2Result | null;
  candidateLog: { errorCount: number; warnCount: number; lines: string[]; problems: string[] };
  costUsd: number | string;
  costAsOf?: { parentTurnId: string; parentSeq: number; turnCount: number };
  diffStat: DiffStat;
  protectedTouched: string[];
  /** Filled by the approval step (scripts/selfedit/Approval.ts, S3.5). */
  approval: Approval | null;
};

export type ProofInputs = ReviewInput & {
  sha: string;
  base: string;
  worktree: string;
  createdAt: string;
  report: GoldenReport | null;
  reportMd: string | null;
  webview2?: Webview2Result | null;
  diffStatText: string;
};

/** `git diff --stat` output: the paths and the summary line. */
export function parseDiffStat(text: string): DiffStat {
  const paths: string[] = [];
  let files = 0;
  let insertions = 0;
  let deletions = 0;
  for (const line of text.split(/\r?\n/)) {
    const summary = /(\d+) files? changed/.exec(line);
    if (summary) {
      files = Number(summary[1]);
      insertions = Number(/(\d+) insertions?\(\+\)/.exec(line)?.[1] ?? 0);
      deletions = Number(/(\d+) deletions?\(-\)/.exec(line)?.[1] ?? 0);
      continue;
    }
    const row = /^\s*(.+?)\s+\|\s+(\d+|Bin)/.exec(line);
    if (row) paths.push((row[1] ?? "").trim());
  }
  return { files: files || paths.length, insertions, deletions, paths };
}

function costOf(report: GoldenReport | null): number {
  return report === null ? 0 : Object.values(report.meta.usdPerModel).reduce((sum, usd) => sum + usd, 0);
}

function goldenStatus(report: GoldenReport | null): string {
  if (report === null) return "NOT RUN";
  const tiers = Object.values(report.tierStatus);
  return tiers.every((s) => s === "PASS" || s === "NOT RUN") && tiers.includes("PASS") ? PASS : "FAIL";
}

export function buildProof(inputs: ProofInputs): ProofBundle {
  const review = reviewCandidate(inputs);
  const diffStat = parseDiffStat(inputs.diffStatText);
  return {
    sha: inputs.sha,
    base: inputs.base,
    worktree: inputs.worktree,
    createdAt: inputs.createdAt,
    gates: (inputs.report?.steps ?? []).map((s) => ({ id: s.id, status: s.status, seconds: s.seconds, ...(s.reason === undefined ? {} : { reason: s.reason }) })),
    golden: { reportMd: inputs.reportMd, status: goldenStatus(inputs.report) },
    webview2: inputs.webview2 ?? null,
    candidateLog: { errorCount: review.errorCount, warnCount: review.warnCount, lines: [...inputs.logLines], problems: review.problems },
    costUsd: costOf(inputs.report),
    diffStat,
    protectedTouched: protectedTouched(diffStat.paths),
    approval: null,
  };
}

/** All gates PASS, no error line, no journal problem. A protected file does not fail it (the user decides). */
export function proofOk(bundle: ProofBundle): boolean {
  return bundle.gates.length > 0 && bundle.gates.every((g) => g.status === PASS) && bundle.candidateLog.errorCount === 0 && bundle.candidateLog.problems.length === 0;
}

export function renderProofMarkdown(bundle: ProofBundle): string {
  const lines = [
    `# Proof for ${bundle.sha}`,
    "",
    `- base: ${bundle.base}`,
    `- worktree: ${bundle.worktree}`,
    `- created: ${bundle.createdAt}`,
    `- result: ${proofOk(bundle) ? "PASS" : "FAIL"}${bundle.protectedTouched.length > 0 ? " (needs the user: protected files touched)" : ""}`,
    `- cost: $${typeof bundle.costUsd === "string" ? bundle.costUsd : bundle.costUsd.toFixed(4)}`,
    ...(bundle.costAsOf ? [`- cost snapshot: parent ${bundle.costAsOf.parentTurnId}, sequence ${bundle.costAsOf.parentSeq}, ${bundle.costAsOf.turnCount} owned turns (parent still active)`] : []),
    `- candidate log: ${bundle.candidateLog.errorCount} error(s), ${bundle.candidateLog.warnCount} warning(s)`,
    `- diff: ${bundle.diffStat.files} file(s), +${bundle.diffStat.insertions} -${bundle.diffStat.deletions}`,
    `- golden: ${bundle.golden.status}`,
    `- webview2: ${bundle.webview2 === null ? "not run" : `${bundle.webview2.ok ? "ok" : "failed"}, ${bundle.webview2.consoleErrors} console error(s)`}`,
    `- approval: ${bundle.approval === null ? "none yet" : `${bundle.approval.decision} by ${bundle.approval.by} at ${bundle.approval.at}`}`,
    "",
    "## Gates",
    "",
    ...(bundle.gates.length === 0 ? ["(none)"] : bundle.gates.map((g) => `- ${g.id}: ${g.status} (${g.seconds}s)${g.reason === undefined ? "" : ` ${g.reason}`}`)),
    "",
    "## Problems",
    "",
    ...(bundle.candidateLog.problems.length === 0 ? ["(none)"] : bundle.candidateLog.problems.map((p) => `- ${p}`)),
    "",
    "## Protected files touched",
    "",
    ...(bundle.protectedTouched.length === 0 ? ["(none)"] : bundle.protectedTouched.map((p) => `- ${p}`)),
    "",
  ];
  return lines.join("\n");
}

/** The bundle with its approval set (a new object; the type of `approval` is unchanged). */
export const withApproval = (bundle: ProofBundle, approval: Approval): ProofBundle => ({ ...bundle, approval });

export type ProofWriter = { mkdir: (dir: string) => void; write: (path: string, text: string) => void };

export function writeProof(dir: string, bundle: ProofBundle, writer: ProofWriter): string[] {
  writer.mkdir(dir);
  const json = `${dir}/${PROOF_JSON}`;
  const md = `${dir}/${PROOF_MD}`;
  writer.write(json, `${JSON.stringify(bundle, null, 2)}\n`);
  writer.write(md, renderProofMarkdown(bundle));
  return [json, md];
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The bundle of a `proof.json` text, or undefined when the shape is wrong. */
export function parseProof(text: string): ProofBundle | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(value) || !isRecord(value.candidateLog) || !isRecord(value.diffStat) || !isRecord(value.golden)) return undefined;
  const strings = ["sha", "base", "worktree", "createdAt"].every((k) => typeof value[k] === "string");
  const ok = strings && Array.isArray(value.gates) && Array.isArray(value.protectedTouched) && (typeof value.costUsd === "number" || typeof value.costUsd === "string") && typeof value.candidateLog.errorCount === "number" && Array.isArray(value.candidateLog.problems) && Array.isArray(value.diffStat.paths);
  return ok ? (value as unknown as ProofBundle) : undefined;
}
