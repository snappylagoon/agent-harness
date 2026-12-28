import { assertNever, shown } from "@agent-harness/plugin-sdk";

import { duplicateOf, sameFinding } from "./Dedupe";
import type { Comparable } from "./Dedupe";
import { fingerprintOf, normalisePath } from "./Finding";
import { FindingState } from "./Names";
import type { FindingCategory, FindingSeverity } from "./Names";
import { FindingEventKind, findingStep } from "./Review";


export const SIMILARITY_THRESHOLD = 0.6;
export const PRIOR_SECTION_MAX = 30;
export const PRIOR_TEXT_CAP = 300;

export interface PriorFinding {
  readonly id: string;
  readonly path: string;
  readonly category: FindingCategory;
  readonly fingerprint: string;
  readonly content: string;
  readonly existing_code?: string;
  readonly start_line: number;
  readonly end_line: number;
  readonly state: FindingState;
  readonly severity?: FindingSeverity;
}

export interface NewFinding {
  readonly path: string;
  readonly content: string;
  readonly existing_code?: string;
  readonly category: FindingCategory;
  readonly start_line?: number;
  readonly end_line?: number;
}


const normalisedTokens = (text: string): ReadonlySet<string> =>
  new Set(
    text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, " ")
      .split(/\s+/)
      .filter((t) => t !== ""),
  );

export function similarity(a: string, b: string): number {
  const x = normalisedTokens(a);
  const y = normalisedTokens(b);
  if (x.size === 0 || y.size === 0) return 0;
  let both = 0;
  for (const t of x) if (y.has(t)) both += 1;
  return both / (x.size + y.size - both);
}

function textScore(a: { readonly content: string; readonly existing_code?: string }, b: { readonly content: string; readonly existing_code?: string }): number {
  const content = similarity(a.content, b.content);
  const hasCode = (a.existing_code ?? "").trim() !== "" && (b.existing_code ?? "").trim() !== "";
  return hasCode ? (content + similarity(a.existing_code ?? "", b.existing_code ?? "")) / 2 : content;
}

const comparable = (f: NewFinding): Comparable => ({
  path: normalisePath(f.path),
  category: f.category,
  fingerprint: fingerprintOf(normalisePath(f.path), f.category, f.existing_code ?? "", f.content),
  start_line: f.start_line ?? 0,
  end_line: f.end_line ?? 0,
});


const MatchTier = { Fingerprint: 3, Overlap: 2, Text: 1 } as const;

interface Candidate {
  readonly next: number;
  readonly prior: number;
  readonly score: number;
  readonly distance: number;
  readonly priorId: string;
}

export function matchPrior(newFindings: readonly NewFinding[], priorFindings: readonly PriorFinding[]): readonly (string | null)[] {
  const candidates: Candidate[] = [];
  newFindings.forEach((f, next) => {
    const c = comparable(f);
    priorFindings.forEach((p, prior) => {
      if (normalisePath(p.path) !== c.path) return;
      const pc: Comparable = { ...p, path: c.path };
      let score: number;
      if (c.fingerprint === p.fingerprint) score = MatchTier.Fingerprint;
      else if (sameFinding(c, pc)) score = MatchTier.Overlap;
      else {
        const text = textScore(f, p);
        if (text < SIMILARITY_THRESHOLD) return;
        score = MatchTier.Text + text;
      }
      candidates.push({ next, prior, score, distance: Math.abs(c.start_line - p.start_line), priorId: p.id });
    });
  });
  candidates.sort((a, b) => b.score - a.score || a.distance - b.distance || (a.priorId < b.priorId ? -1 : a.priorId > b.priorId ? 1 : 0) || a.next - b.next);
  const out: (string | null)[] = newFindings.map(() => null);
  const claimed = new Set<number>();
  for (const c of candidates) {
    if (out[c.next] !== null || claimed.has(c.prior)) continue;
    out[c.next] = c.priorId;
    claimed.add(c.prior);
  }
  return out;
}


export const CarryAction = { Keep: "keep", Resolve: "resolve", Suppress: "suppress" } as const;
export type CarryAction = (typeof CarryAction)[keyof typeof CarryAction];

export interface CarryOutcome {
  readonly refound: ReadonlySet<string>;
}

export interface Carried {
  readonly id: string;
  readonly action: CarryAction;
  readonly next: FindingState;
  readonly reason: string;
}

const carried = (p: PriorFinding, action: CarryAction, next: FindingState, reason: string): Carried => ({ id: p.id, action, next, reason });

function resolveOrKeep(p: PriorFinding): Carried {
  const step = findingStep(p.state, FindingEventKind.Remove);
  return step.applied
    ? carried(p, CarryAction.Resolve, step.machine, "not found again in a complete review of a new head")
    : carried(p, CarryAction.Keep, p.state, step.reason ?? "no remove edge");
}

export function carryOver(
  prior: readonly PriorFinding[],
  newOutcome: CarryOutcome,
  ledgerComplete: boolean,
  headChanged: boolean,
  cappedRun: boolean,
): readonly Carried[] {
  const mayResolve = ledgerComplete && headChanged && !cappedRun;
  return prior.map((p): Carried => {
    const refound = newOutcome.refound.has(p.id);
    switch (p.state) {
      case FindingState.Pending:
      case FindingState.Confirmed:
        if (refound) return carried(p, CarryAction.Keep, p.state, "found again");
        return mayResolve ? resolveOrKeep(p) : carried(p, CarryAction.Keep, p.state, "review incomplete, head unchanged or cut by a cap");
      case FindingState.Dismissed:
      case FindingState.FalsePositive:
        return refound ? carried(p, CarryAction.Suppress, p.state, "found again but already triaged: not raised again") : carried(p, CarryAction.Keep, p.state, "triaged, unchanged");
      case FindingState.Removed:
      case FindingState.Applied:
        return carried(p, CarryAction.Keep, p.state, "final, unchanged");
      default:
        return assertNever(p.state);
    }
  });
}


export interface PriorBlockOptions {
  readonly sectionMax?: number;
  readonly textCap?: number;
}

export const NOT_APPLIED_NOTE = "A finding that was not applied is not rejected: do not treat it as dismissed.";

const byPlace = (a: PriorFinding, b: PriorFinding): number =>
  (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) || a.start_line - b.start_line || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function section(title: string, items: readonly PriorFinding[], max: number, cap: number): string[] {
  if (items.length === 0) return [];
  const lines = [title];
  for (const p of [...items].sort(byPlace).slice(0, max)) {
    const severity = p.severity === undefined ? "" : ` ${p.severity}`;
    lines.push(`- ${p.id} ${p.path}:${p.start_line}-${p.end_line} ${p.category}${severity}: ${shown(p.content, cap)}`);
  }
  if (items.length > max) lines.push(`${items.length - max} more not shown`);
  return lines;
}

export function priorFindingsBlock(prior: readonly PriorFinding[], options: PriorBlockOptions = {}): string {
  if (prior.length === 0) return "";
  const max = options.sectionMax ?? PRIOR_SECTION_MAX;
  const cap = options.textCap ?? PRIOR_TEXT_CAP;
  const active = prior.filter((p) => p.state === FindingState.Pending || p.state === FindingState.Confirmed);
  const closed = prior.filter((p) => p.state === FindingState.Dismissed || p.state === FindingState.FalsePositive);
  const parts = [
    ...section("Earlier findings to repeat if still present:", active, max, cap),
    ...section("Earlier findings never to raise again:", closed, max, cap),
  ];
  if (parts.length === 0) return "";
  return [...parts, NOT_APPLIED_NOTE].join("\n");
}


export interface EarlierComment {
  readonly path: string;
  readonly body: string;
  readonly start_line: number;
  readonly end_line: number;
  readonly category?: FindingCategory;
  readonly fingerprint?: string;
}

export interface RepeatCandidate extends NewFinding {
  readonly id?: string;
}

export type RepeatCheck =
  | { readonly suppressed: false; readonly by: null }
  | { readonly suppressed: true; readonly by: EarlierComment };

export function repeatSuppressed(candidate: RepeatCandidate, earlierComments: readonly EarlierComment[]): RepeatCheck {
  const c = comparable(candidate);
  const samePath = earlierComments.filter((e) => normalisePath(e.path) === c.path);
  const withFingerprint = samePath.filter((e) => e.fingerprint !== undefined);
  const located = samePath.flatMap((e) => (e.category === undefined ? [] : [{ ...e, fingerprint: e.fingerprint ?? "", path: c.path, category: e.category }]));
  const by =
    withFingerprint.find((e) => e.fingerprint === c.fingerprint) ??
    duplicateOf(c, located) ??
    samePath.find((e) => candidate.id !== undefined && e.body.includes(candidate.id)) ??
    samePath.find((e) => similarity(candidate.content, e.body) >= SIMILARITY_THRESHOLD) ??
    null;
  return by === null ? { suppressed: false, by: null } : { suppressed: true, by };
}
