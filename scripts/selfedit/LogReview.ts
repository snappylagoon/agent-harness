import { SIDECAR_ALLOW, scanSidecarLog } from "../golden/DesktopCheck";
import type { Finding, VerifyResult } from "../../tests/golden/support/JournalVerifier";

export type LogReview = { ok: boolean; errorCount: number; warnCount: number; problems: string[]; summary: string };

const HARD_ERROR = /error|panic|ECONNREFUSED|Access is denied|EADDRINUSE/i;

function levelOf(line: string): string | undefined {
  try {
    const value = JSON.parse(line) as { level?: unknown } | null;
    return typeof value?.level === "string" ? value.level : undefined;
  } catch {
    return undefined;
  }
}

function isWarning(line: string): boolean {
  const level = levelOf(line);
  return level === undefined ? !HARD_ERROR.test(line) : level === "warn";
}

export function reviewCandidateLog(lines: readonly string[], allow: readonly (RegExp | string)[] = SIDECAR_ALLOW): { errors: string[]; warnings: string[] } {
  const failing = scanSidecarLog(lines, allow);
  return { errors: failing.filter((line) => !isWarning(line)), warnings: failing.filter(isWarning) };
}

export function reviewJournal(result: VerifyResult): string[] {
  const line = (f: Finding): string => `journal [${f.rule}] session ${f.session} turn ${f.turn}${f.seq === undefined ? "" : ` seq ${f.seq}`}: ${f.message}`;
  return result.findings.map(line);
}

export type ReviewInput = { logLines: readonly string[]; journal?: VerifyResult; allow?: readonly (RegExp | string)[] };

export function reviewCandidate(input: ReviewInput): LogReview {
  const { errors, warnings } = reviewCandidateLog(input.logLines, input.allow);
  const journal = input.journal === undefined ? [] : reviewJournal(input.journal);
  const problems = [...errors.map((line) => `log: ${line}`), ...journal];
  const ok = problems.length === 0;
  return {
    ok,
    errorCount: errors.length,
    warnCount: warnings.length,
    problems,
    summary: `${errors.length} error line(s), ${warnings.length} warning line(s), ${journal.length} journal finding(s): ${ok ? "clean" : "not clean"}`,
  };
}
