/**
 * The log reviewer of a candidate (S3.3, docs/SELF_EDIT.md): the G51 pattern. An error line in the candidate log or a journal
 * verifier finding fails; only the known `busy` race is allowed; warnings are counted. Pure: the lines and the verifier result are given.
 */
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

/** A failing sidecar line is a warning when its JSON level is `warn`, or when it is an `api:` line that only says warn. */
function isWarning(line: string): boolean {
  const level = levelOf(line);
  return level === undefined ? !HARD_ERROR.test(line) : level === "warn";
}

/** The failing lines of the candidate log (`scanSidecarLog`, only `busy` allowed by default), split into errors and warnings. */
export function reviewCandidateLog(lines: readonly string[], allow: readonly (RegExp | string)[] = SIDECAR_ALLOW): { errors: string[]; warnings: string[] } {
  const failing = scanSidecarLog(lines, allow);
  return { errors: failing.filter((line) => !isWarning(line)), warnings: failing.filter(isWarning) };
}

/** The verifier findings as problem lines. */
export function reviewJournal(result: VerifyResult): string[] {
  const line = (f: Finding): string => `journal [${f.rule}] session ${f.session} turn ${f.turn}${f.seq === undefined ? "" : ` seq ${f.seq}`}: ${f.message}`;
  return result.findings.map(line);
}

export type ReviewInput = { logLines: readonly string[]; journal?: VerifyResult; allow?: readonly (RegExp | string)[] };

/** Fails on any error line and on any journal finding. Warnings are counted, not failed. */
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
