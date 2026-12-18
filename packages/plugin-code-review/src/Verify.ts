import { shown } from "@agent-harness/core";

import { snippetLines } from "./Anchor";
import { FindingSeverity, FindingVerdict } from "./Names";
import type { FiledFinding } from "./Finding";

/**
 * Verification pieces (keep-list K14, K16, K17, K18). All pure: no model call, no network. A finding is only ever removed on
 * explicit evidence; every missing or failed input keeps it.
 */

// ---- (a) verdicts ------------------------------------------------------------------------------------------------------------

/** A verifier result. `failed` means the verifier itself failed (error, timeout, bad output): the finding is kept. */
export type VerdictEntry = { readonly verdict: FindingVerdict } | { readonly failed: true };

/** Verdicts are keyed by the INDEX of the finding in the list passed to `applyVerdicts`. */
export type VerdictMap = ReadonlyMap<number, VerdictEntry>;

export interface VerifiedFinding<T extends FiledFinding = FiledFinding> {
  readonly finding: T;
  /** Confirmed, or Plausible (kept but marked). A finding with no usable verdict is Plausible too. */
  readonly verdict: FindingVerdict;
  /** True when the finding is kept without a confirmation: plausible, missing verdict or failed verifier. */
  readonly plausible: boolean;
}

export interface VerdictOutcome<T extends FiledFinding = FiledFinding> {
  readonly kept: readonly VerifiedFinding<T>[];
  readonly dropped: readonly T[];
}

/** Drops a finding ONLY on an explicit refuted verdict. */
export function applyVerdicts<T extends FiledFinding>(findings: readonly T[], verdicts: VerdictMap): VerdictOutcome<T> {
  const kept: VerifiedFinding<T>[] = [];
  const dropped: T[] = [];
  findings.forEach((finding, index) => {
    const entry = verdicts.get(index);
    if (entry !== undefined && "verdict" in entry) {
      if (entry.verdict === FindingVerdict.Refuted) dropped.push(finding);
      else if (entry.verdict === FindingVerdict.Confirmed) kept.push({ finding, verdict: FindingVerdict.Confirmed, plausible: false });
      else kept.push({ finding, verdict: FindingVerdict.Plausible, plausible: true });
      return;
    }
    kept.push({ finding, verdict: FindingVerdict.Plausible, plausible: true });
  });
  return { kept, dropped };
}

// ---- (b) conservative filter -------------------------------------------------------------------------------------------------

/** Topics a filter never removes. Snake_case wire strings, compared case-insensitively with the category. */
export const DEFAULT_PROTECTED_TOPICS: readonly string[] = ["memory_safety", "concurrency", "compatibility", "security"];

/** Whether the diff proves the finding wrong. */
export interface Judgement {
  readonly provenWrong: boolean;
  readonly reason: string;
}

/** Judgements are keyed by the INDEX of the finding. */
export type JudgementMap = ReadonlyMap<number, Judgement>;

export interface FilterOutcome<T extends FiledFinding = FiledFinding> {
  readonly kept: readonly T[];
  readonly removed: readonly { readonly finding: T; readonly reason: string }[];
}

/** Removes a finding only when `provenWrong` is true, it is not critical and its category is not protected. A missing judgement keeps. */
export function conservativeFilter<T extends FiledFinding>(
  findings: readonly T[],
  judgements: JudgementMap,
  protectedTopics: readonly string[] = DEFAULT_PROTECTED_TOPICS,
): FilterOutcome<T> {
  const protectedSet = new Set(protectedTopics.map((t) => t.toLowerCase()));
  const kept: T[] = [];
  const removed: { finding: T; reason: string }[] = [];
  findings.forEach((finding, index) => {
    const judgement = judgements.get(index);
    const protectedFinding = finding.severity === FindingSeverity.Critical || protectedSet.has(String(finding.category).toLowerCase());
    if (judgement !== undefined && judgement.provenWrong && !protectedFinding) removed.push({ finding, reason: judgement.reason });
    else kept.push(finding);
  });
  return { kept, removed };
}

// ---- (c) evidence pack -------------------------------------------------------------------------------------------------------

export interface GrepHit {
  readonly path: string;
  readonly line: number;
  readonly text: string;
}

/** The read-only port the evidence pack uses. */
export interface EvidenceReader {
  readLines(path: string, from: number, to: number): string;
  grep(pattern: string): readonly GrepHit[];
  hunkFor(path: string, line: number): string | undefined;
}

export const EVIDENCE_CONTEXT_LINES = 10;
export const EVIDENCE_MAX_CALLERS = 5;
export const EVIDENCE_CODE_CUT = 1500;
export const EVIDENCE_CALLER_CUT = 160;
export const EVIDENCE_HUNK_CUT = 1500;
export const EVIDENCE_TOTAL_CUT = 4000;

export interface EvidenceParts {
  readonly symbol: string | null;
  readonly code: string;
  readonly callers: readonly GrepHit[];
  readonly hunk: string | null;
}

export interface EvidencePack {
  readonly parts: EvidenceParts;
  readonly text: string;
}

const KEYWORDS = new Set(["function", "return", "const", "let", "var", "if", "else", "for", "while", "switch", "case", "new", "this", "true", "false", "null", "undefined", "async", "await", "class", "import", "export", "from", "throw", "catch", "try", "void", "typeof"]);

/** The symbol a finding is about: the first called identifier of its quoted code, else the first long identifier. */
export function symbolOf(finding: FiledFinding): string | null {
  const code = finding.existing_code;
  for (const m of code.matchAll(/\b([A-Za-z_$][\w$]{2,})\s*\(/g)) {
    if (!KEYWORDS.has(m[1] ?? "")) return m[1] ?? null;
  }
  for (const m of code.matchAll(/\b([A-Za-z_$][\w$]{3,})\b/g)) {
    if (!KEYWORDS.has(m[1] ?? "")) return m[1] ?? null;
  }
  return null;
}

const escapeRegExp = (text: string): string => text.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Program-built evidence for the adversary or verifier: code around the finding, callers by grep, the diff hunk. Deterministic and bounded. */
export function buildEvidencePack(finding: FiledFinding, reader: EvidenceReader): EvidencePack {
  const start = Math.max(1, finding.start_line ?? 1);
  const end = Math.max(start, finding.end_line ?? start);
  const from = Math.max(1, start - EVIDENCE_CONTEXT_LINES);
  const to = end + EVIDENCE_CONTEXT_LINES;
  const code = shown(reader.readLines(finding.path, from, to) ?? "", EVIDENCE_CODE_CUT);
  const symbol = symbolOf(finding);
  const callers =
    symbol === null
      ? []
      : reader
          .grep(escapeRegExp(symbol))
          .filter((hit) => !(hit.path === finding.path && hit.line >= start && hit.line <= end))
          .slice(0, EVIDENCE_MAX_CALLERS)
          .map((hit) => ({ path: hit.path, line: hit.line, text: shown(hit.text.trim(), EVIDENCE_CALLER_CUT) }));
  const hunkRaw = reader.hunkFor(finding.path, start);
  const hunk = hunkRaw === undefined || hunkRaw === "" ? null : shown(hunkRaw, EVIDENCE_HUNK_CUT);
  const sections = [
    `Code ${finding.path}:${from}-${to}\n${code === "" ? "(not available)" : code}`,
    symbol === null ? "Callers: no symbol" : callers.length === 0 ? `Callers of ${symbol}: none found` : `Callers of ${symbol}:\n${callers.map((c) => `${c.path}:${c.line}: ${c.text}`).join("\n")}`,
    `Diff hunk:\n${hunk ?? "(not available)"}`,
  ];
  return { parts: { symbol, code, callers, hunk }, text: shown(sections.join("\n\n"), EVIDENCE_TOTAL_CUT) };
}

// ---- (d) adversary targets ---------------------------------------------------------------------------------------------------

export interface AdversaryTargets<T extends FiledFinding = FiledFinding> {
  readonly targets: readonly T[];
  /** Critical and high findings beyond a configured cap. Never dropped: the caller reports them as unchecked. */
  readonly unchecked: readonly T[];
}

/** Every critical and high finding is a target (critical first). A `cap` is opt-in; the overflow is returned in `unchecked`. */
export function adversaryTargets<T extends FiledFinding>(findings: readonly T[], cap?: number): AdversaryTargets<T> {
  const critical = findings.filter((f) => f.severity === FindingSeverity.Critical);
  const high = findings.filter((f) => f.severity === FindingSeverity.High);
  const all = [...critical, ...high];
  if (cap === undefined) return { targets: all, unchecked: [] };
  const n = Math.max(0, Math.floor(cap));
  return { targets: all.slice(0, n), unchecked: all.slice(n) };
}

// ---- (e) fix usable ----------------------------------------------------------------------------------------------------------

const OPENERS: Readonly<Record<string, string>> = { ")": "(", "]": "[", "}": "{" };
const QUOTES = new Set(["'", '"', "`"]);

/** Balanced brackets and terminated quotes; brackets inside string literals and `//` comments are ignored. */
export function balanced(code: string): boolean {
  const stack: string[] = [];
  let quote: string | null = null;
  for (let i = 0; i < code.length; i++) {
    const c = code[i] ?? "";
    if (quote !== null) {
      if (c === "\\") i++;
      else if (c === quote) quote = null;
      else if (c === "\n" && quote !== "`") return false;
      continue;
    }
    if (c === "/" && code[i + 1] === "/") {
      while (i < code.length && code[i] !== "\n") i++;
      continue;
    }
    if (QUOTES.has(c)) quote = c;
    else if (c === "(" || c === "[" || c === "{") stack.push(c);
    else if (c in OPENERS && stack.pop() !== OPENERS[c]) return false;
  }
  return quote === null && stack.length === 0;
}

/** False when the suggested code is empty, the same as the quoted code, or visibly broken. */
export function fixUsable(finding: FiledFinding): boolean {
  const fix = finding.suggestion_code;
  if (fix === undefined || fix.trim() === "") return false;
  if (snippetLines(fix).join("\n") === snippetLines(finding.existing_code).join("\n")) return false;
  return balanced(fix);
}

/** The finding without `suggestion_code` when its fix is unusable (the comment text and every other field stay), else the same object. */
export function stripUnusableFix<T extends FiledFinding>(finding: T): T {
  if (finding.suggestion_code === undefined || fixUsable(finding)) return finding;
  const { suggestion_code: _dropped, ...rest } = finding;
  return rest as T;
}
