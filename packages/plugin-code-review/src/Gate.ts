import { assertNever } from "@agent-harness/core";

import { BlockingReason, CommitStatusState, FailureClass, FindingCategory, FindingSeverity, FindingState, FindingVerdict, GateEvent, GateState, ReviewDepth, ReviewState, SEVERITY_ORDER } from "./Names";
import { globToRegExp } from "./Select";

/**
 * The merge gate of one review head (docs/specs/2026-12-17-pr-review-merge-gate-keep-list.md, section 4). Two pure parts:
 * `gateStep` is the state machine of the verdict, `evaluateGate` is the rule run that turns a ledger and findings into a
 * verdict. The gate fails closed: every error is state `error`, never `passed`. Nothing here reads a clock, a store or a network.
 */

export const GATE_STATUS_CONTEXT = "agent-harness/code-review";
export const STATUS_DESCRIPTION_MAX = 140;

/** The CI status of the head, as the code host reports it. */
export const CiStatus = { Success: "success", Failure: "failure", Pending: "pending", Unknown: "unknown" } as const;
export type CiStatus = (typeof CiStatus)[keyof typeof CiStatus];

/** Which rules a depth runs. Severity and ledger rules run at every depth. */
export interface GateRules {
  readonly ci: boolean;
  readonly size: boolean;
  readonly riskyPaths: boolean;
  readonly stale: boolean;
}
export const GATE_RULES: Readonly<Record<ReviewDepth, GateRules>> = {
  [ReviewDepth.Quick]: { ci: false, size: false, riskyPaths: false, stale: false },
  [ReviewDepth.Standard]: { ci: true, size: true, riskyPaths: false, stale: false },
  [ReviewDepth.Deep]: { ci: true, size: true, riskyPaths: true, stale: true },
};

export interface CommitStatus {
  readonly state: CommitStatusState;
  /** At most `STATUS_DESCRIPTION_MAX` characters. */
  readonly description: string;
  readonly context: string;
}

const clip = (text: string): string => (text.length <= STATUS_DESCRIPTION_MAX ? text : `${text.slice(0, STATUS_DESCRIPTION_MAX - 1)}…`);
const statusOf = (state: CommitStatusState, description: string): CommitStatus => ({ state, description: clip(description), context: GATE_STATUS_CONTEXT });

export interface Waiver {
  readonly actor: string;
  readonly reason: string;
  /** ISO time, passed in by the caller. */
  readonly at: string;
  readonly headSha: string;
}

export interface GateCounts {
  /** Blocking findings by severity. */
  readonly bySeverity: Readonly<Record<FindingSeverity, number>>;
  readonly failedFiles: number;
}

// ---------------------------------------------------------------------------------------------------------------------
// The state machine

export type GateMachine =
  | { readonly state: typeof GateState.Pending; readonly headSha: string }
  | { readonly state: typeof GateState.Evaluating; readonly headSha: string; readonly ledger: ReviewState }
  | { readonly state: typeof GateState.Passed; readonly headSha: string; readonly description: string }
  | { readonly state: typeof GateState.Blocked; readonly headSha: string; readonly reasons: readonly BlockingReason[]; readonly counts: GateCounts }
  | { readonly state: typeof GateState.Waived; readonly headSha: string; readonly waiver: Waiver }
  | { readonly state: typeof GateState.Error; readonly headSha: string; readonly message: string };

export const newGate = (headSha: string): GateMachine => ({ state: GateState.Pending, headSha });

export type GateEventInput =
  | { readonly kind: typeof GateEvent.ReviewFinalOk; readonly ledger: ReviewState }
  | { readonly kind: typeof GateEvent.ReviewFinalFailed; readonly ledger: ReviewState }
  | { readonly kind: typeof GateEvent.ReviewFinalSkipped; readonly ledger: ReviewState }
  | { readonly kind: typeof GateEvent.RulesPass; readonly partialFiles: readonly string[] }
  | { readonly kind: typeof GateEvent.RulesBlock; readonly reasons: readonly BlockingReason[]; readonly counts: GateCounts }
  | { readonly kind: typeof GateEvent.RulesError; readonly message: string }
  | { readonly kind: typeof GateEvent.Waive; readonly waiver: Waiver }
  | { readonly kind: typeof GateEvent.NewHead; readonly headSha: string }
  | { readonly kind: typeof GateEvent.Rerun };

export interface GateContext {
  /** Whether the actor of a waive event is a member of the project. */
  readonly isProjectMember: boolean;
}

export interface GateStep {
  readonly state: GateMachine;
  readonly applied: boolean;
  /** Why the event was not applied; null when it was. */
  readonly reason: string | null;
  /** The commit status to post as a side effect of this transition; null when the transition posts none. */
  readonly status: CommitStatus | null;
}

/** The legal rows of the transition table: the pairs `gateStep` may apply, before the guards. */
export const GATE_TRANSITIONS: readonly { readonly from: GateState | "any"; readonly event: GateEvent; readonly to: GateState }[] = [
  { from: GateState.Pending, event: GateEvent.ReviewFinalOk, to: GateState.Evaluating },
  { from: GateState.Pending, event: GateEvent.ReviewFinalFailed, to: GateState.Error },
  { from: GateState.Pending, event: GateEvent.ReviewFinalSkipped, to: GateState.Passed },
  { from: GateState.Evaluating, event: GateEvent.RulesPass, to: GateState.Passed },
  { from: GateState.Evaluating, event: GateEvent.RulesBlock, to: GateState.Blocked },
  { from: GateState.Evaluating, event: GateEvent.RulesError, to: GateState.Error },
  { from: GateState.Blocked, event: GateEvent.Waive, to: GateState.Waived },
  { from: "any", event: GateEvent.NewHead, to: GateState.Pending },
  { from: GateState.Error, event: GateEvent.Rerun, to: GateState.Pending },
];

const done = (state: GateMachine, status: CommitStatus | null): GateStep => ({ state, applied: true, reason: null, status });
const refused = (state: GateMachine, reason: string): GateStep => ({ state, applied: false, reason, status: null });

const nonEmpty = (text: unknown): text is string => typeof text === "string" && text.trim().length > 0;

export const countsLine = (counts: GateCounts): string => {
  const parts = SEVERITY_ORDER.filter((severity) => counts.bySeverity[severity] > 0).map((severity) => `${counts.bySeverity[severity]} ${severity}`);
  if (counts.failedFiles > 0) parts.push(`${counts.failedFiles} failed file${counts.failedFiles === 1 ? "" : "s"}`);
  return parts.length === 0 ? "no counts" : parts.join(", ");
};

export const partialDescription = (files: readonly string[]): string => `passed, partial review: not reviewed ${files.join(", ")}`;

export function gateStep(machine: GateMachine, event: GateEventInput, context: GateContext): GateStep {
  const illegal = (): GateStep => refused(machine, `${event.kind} in ${machine.state}`);
  switch (event.kind) {
    case GateEvent.ReviewFinalOk:
      if (machine.state !== GateState.Pending) return illegal();
      if (event.ledger !== ReviewState.Complete && event.ledger !== ReviewState.Partial) return refused(machine, `${event.kind} needs a complete or partial ledger, not ${event.ledger}`);
      return done({ state: GateState.Evaluating, headSha: machine.headSha, ledger: event.ledger }, null);
    case GateEvent.ReviewFinalFailed: {
      if (machine.state !== GateState.Pending) return illegal();
      if (event.ledger !== ReviewState.Failed && event.ledger !== ReviewState.Cancelled) return refused(machine, `${event.kind} needs a failed or cancelled ledger, not ${event.ledger}`);
      const message = `review ${event.ledger}`;
      return done({ state: GateState.Error, headSha: machine.headSha, message }, statusOf(CommitStatusState.Error, `gate error: ${message}`));
    }
    case GateEvent.ReviewFinalSkipped: {
      if (machine.state !== GateState.Pending) return illegal();
      if (event.ledger !== ReviewState.Skipped) return refused(machine, `${event.kind} needs a skipped ledger, not ${event.ledger}`);
      const description = "skipped: nothing to review";
      return done({ state: GateState.Passed, headSha: machine.headSha, description }, statusOf(CommitStatusState.Success, description));
    }
    case GateEvent.RulesPass: {
      if (machine.state !== GateState.Evaluating) return illegal();
      const partial = machine.ledger === ReviewState.Partial;
      if (partial && event.partialFiles.length === 0) return refused(machine, `${event.kind} on a partial ledger must name the files`);
      const description = partial ? partialDescription(event.partialFiles) : "passed";
      return done({ state: GateState.Passed, headSha: machine.headSha, description }, statusOf(CommitStatusState.Success, description));
    }
    case GateEvent.RulesBlock:
      if (machine.state !== GateState.Evaluating) return illegal();
      if (event.reasons.length === 0) return refused(machine, `${event.kind} needs at least one reason`);
      return done(
        { state: GateState.Blocked, headSha: machine.headSha, reasons: event.reasons, counts: event.counts },
        statusOf(CommitStatusState.Failure, `blocked: ${countsLine(event.counts)} (${event.reasons.join(", ")})`),
      );
    case GateEvent.RulesError:
      if (machine.state !== GateState.Evaluating) return illegal();
      return done({ state: GateState.Error, headSha: machine.headSha, message: event.message }, statusOf(CommitStatusState.Error, `gate error: ${event.message}`));
    case GateEvent.Waive: {
      if (machine.state !== GateState.Blocked) return illegal();
      if (!context.isProjectMember) return refused(machine, `${event.kind} needs a project member`);
      const waived = waiverIfValid(machine.headSha, event.waiver);
      if (typeof waived === "string") return refused(machine, waived);
      return done({ state: GateState.Waived, headSha: machine.headSha, waiver: waived }, statusOf(CommitStatusState.Success, waiverDescription(waived)));
    }
    case GateEvent.NewHead:
      if (!nonEmpty(event.headSha)) return refused(machine, `${event.kind} needs a head sha`);
      if (event.headSha === machine.headSha) return refused(machine, `${event.kind} with the same head sha`);
      // The old verdict stays on the old sha: the caller keeps the old record, this is a fresh machine for the new sha.
      return done(newGate(event.headSha), null);
    case GateEvent.Rerun:
      if (machine.state !== GateState.Error) return illegal();
      return done(newGate(machine.headSha), null);
    default:
      return assertNever(event);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The waiver

const waiverDescription = (waiver: Waiver): string => `waived by ${waiver.actor}: ${waiver.reason}`;

/** The trimmed waiver, or the reason it is refused. */
function waiverIfValid(headSha: string, waiver: Waiver): Waiver | string {
  if (!nonEmpty(waiver.actor)) return "a waiver needs an actor";
  if (!nonEmpty(waiver.reason)) return "a waiver needs a reason";
  if (waiver.headSha !== headSha) return `a waiver of ${waiver.headSha} does not apply to ${headSha}`;
  return { actor: waiver.actor.trim(), reason: waiver.reason.trim(), at: waiver.at, headSha: waiver.headSha };
}

export interface GateVerdict {
  readonly state: typeof GateState.Passed | typeof GateState.Blocked | typeof GateState.Error | typeof GateState.Waived;
  readonly headSha: string;
  readonly reasons: readonly BlockingReason[];
  readonly counts: GateCounts;
  readonly blockingFindings: readonly GateFinding[];
  readonly status: CommitStatus;
  readonly waiver?: Waiver;
}

export interface WaiverResult {
  readonly gate: GateVerdict;
  readonly applied: boolean;
  readonly reason: string | null;
}

/** A waiver turns a blocked gate of the same head into a waived one. Anything else leaves the gate as it is. */
export function applyWaiver(gate: GateVerdict, waiver: Waiver): WaiverResult {
  if (gate.state !== GateState.Blocked) return { gate, applied: false, reason: `${GateEvent.Waive} in ${gate.state}` };
  const waived = waiverIfValid(gate.headSha, waiver);
  if (typeof waived === "string") return { gate, applied: false, reason: waived };
  return { gate: { ...gate, state: GateState.Waived, waiver: waived, status: statusOf(CommitStatusState.Success, waiverDescription(waived)) }, applied: true, reason: null };
}

// ---------------------------------------------------------------------------------------------------------------------
// The rules

export interface GateLedgerItem {
  readonly path: string;
  readonly failed: boolean;
  readonly failure?: FailureClass;
}

export interface GateFinding {
  readonly severity: FindingSeverity;
  readonly category: FindingCategory;
  readonly state: FindingState;
  readonly verdict?: FindingVerdict;
  /** The bar's classification: true blocks, false does not, undefined means the bar could not classify. */
  readonly blocking?: boolean;
  /** The flag the model supplied. It can add a block, never remove one. */
  readonly modelBlocking?: boolean;
}

export interface GateInput {
  readonly ledger: { readonly state: ReviewState; readonly items: readonly GateLedgerItem[] };
  readonly findings: readonly GateFinding[];
  readonly ciStatus: CiStatus;
  readonly changedLines: number;
  readonly changedLineCap: number;
  readonly riskyPathGlobs: readonly string[];
  readonly depth: ReviewDepth;
  readonly headSha: string;
  readonly currentHeadSha: string;
  readonly waiver?: Waiver;
}

const IGNORED_STATES: ReadonlySet<FindingState> = new Set([FindingState.Dismissed, FindingState.FalsePositive, FindingState.Removed, FindingState.Applied]);
const SEVERITY_BLOCKS: ReadonlySet<FindingSeverity> = new Set([FindingSeverity.Critical, FindingSeverity.High]);

/** Whether one finding blocks. A refuted or settled finding never does; the model flag only adds. */
export function findingBlocks(finding: GateFinding): boolean {
  if (IGNORED_STATES.has(finding.state)) return false;
  if (finding.verdict === FindingVerdict.Refuted) return false;
  if (finding.blocking === true) return true;
  if (finding.modelBlocking === true) return true;
  if (finding.blocking === false) return false;
  return SEVERITY_BLOCKS.has(finding.severity);
}

const has = (values: Record<string, string>, value: unknown): boolean => Object.values(values).includes(value as string);
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const count = (value: unknown): boolean => typeof value === "number" && Number.isFinite(value) && value >= 0;

/** The first reason the input is malformed, or null. */
function malformed(input: unknown): string | null {
  if (!isObject(input)) return "input is not an object";
  if (!nonEmpty(input.headSha)) return "missing head sha";
  if (!nonEmpty(input.currentHeadSha)) return "missing current head sha";
  if (!has(ReviewDepth, input.depth)) return "unknown depth";
  if (!has(CiStatus, input.ciStatus)) return "unknown ci status";
  if (!count(input.changedLines) || !count(input.changedLineCap)) return "changed line counts are not numbers";
  if (!Array.isArray(input.riskyPathGlobs) || !input.riskyPathGlobs.every((glob) => typeof glob === "string")) return "risky path globs are not a list of strings";
  if (!isObject(input.ledger) || !has(ReviewState, input.ledger.state) || !Array.isArray(input.ledger.items)) return "ledger is malformed";
  if (!input.ledger.items.every((item) => isObject(item) && typeof item.path === "string" && typeof item.failed === "boolean")) return "ledger items are malformed";
  if (!Array.isArray(input.findings)) return "findings are not a list";
  const bad = input.findings.some(
    (f) => !isObject(f) || !has(FindingSeverity, f.severity) || !has(FindingCategory, f.category) || !has(FindingState, f.state) || (f.verdict !== undefined && !has(FindingVerdict, f.verdict)),
  );
  return bad ? "a finding is malformed" : null;
}

const emptyCounts = (failedFiles: number): GateCounts => ({
  bySeverity: { [FindingSeverity.Critical]: 0, [FindingSeverity.High]: 0, [FindingSeverity.Medium]: 0, [FindingSeverity.Low]: 0 },
  failedFiles,
});

const errorVerdict = (headSha: string, description: string, reasons: readonly BlockingReason[] = []): GateVerdict => ({
  state: GateState.Error,
  headSha,
  reasons,
  counts: emptyCounts(0),
  blockingFindings: [],
  status: statusOf(CommitStatusState.Error, description),
});

/** The files named in a description, as many as fit. */
const nameFiles = (prefix: string, files: readonly string[]): string => {
  let out = prefix;
  for (const [index, file] of files.entries()) {
    const next = `${out}${index === 0 ? "" : ", "}${file}`;
    if (next.length > STATUS_DESCRIPTION_MAX - 1 && index > 0) return clip(`${out}, +${files.length - index} more`);
    out = next;
  }
  return clip(out);
};

/** Evaluate the gate of one head. Pure, fails closed, never throws: a malformed input or a thrown error is state `error`. */
export function evaluateGate(input: GateInput): GateVerdict {
  let headSha = "";
  try {
    const problem = malformed(input);
    if (problem !== null) return errorVerdict(isObject(input) && typeof input.headSha === "string" ? input.headSha : "", `gate error: ${problem}`);
    headSha = input.headSha;
    const rules = GATE_RULES[input.depth];
    if (rules.stale && input.headSha !== input.currentHeadSha) return errorVerdict(headSha, `gate error: stale review of ${input.headSha}, head is now ${input.currentHeadSha}`);
    const ledger = input.ledger.state;
    switch (ledger) {
      case ReviewState.Failed:
      case ReviewState.Cancelled:
        return errorVerdict(headSha, `gate error: review ${ledger}`, [BlockingReason.LedgerFailed]);
      case ReviewState.Selecting:
      case ReviewState.Running:
        return errorVerdict(headSha, `gate error: review not final (${ledger})`);
      case ReviewState.Skipped:
        return { ...errorVerdict(headSha, ""), state: GateState.Passed, status: statusOf(CommitStatusState.Success, "skipped: nothing to review") };
      case ReviewState.Complete:
      case ReviewState.Partial:
        break;
      default:
        return assertNever(ledger);
    }
    const failedPaths = input.ledger.items.filter((item) => item.failed).map((item) => item.path);
    const blockingFindings = input.findings.filter(findingBlocks);
    const counts = emptyCounts(failedPaths.length);
    for (const finding of blockingFindings) (counts.bySeverity as Record<FindingSeverity, number>)[finding.severity]++;

    const reasons: BlockingReason[] = [];
    if (blockingFindings.length > 0) reasons.push(BlockingReason.Finding);
    if (rules.ci && input.ciStatus === CiStatus.Failure) reasons.push(BlockingReason.CiFailed);
    if (rules.riskyPaths) {
      const risky = input.riskyPathGlobs.map((glob) => globToRegExp(glob));
      if (failedPaths.some((path) => risky.some((re) => re.test(path)))) reasons.push(BlockingReason.RiskyPathUnreviewed);
    }
    if (rules.size && input.changedLines > input.changedLineCap && ledger !== ReviewState.Complete) reasons.push(BlockingReason.OversizeIncomplete);

    const ci = input.ciStatus === CiStatus.Pending || input.ciStatus === CiStatus.Unknown ? ` (CI ${input.ciStatus})` : "";
    if (reasons.length > 0) {
      const blocked: GateVerdict = { state: GateState.Blocked, headSha, reasons, counts, blockingFindings, status: statusOf(CommitStatusState.Failure, `blocked: ${countsLine(counts)} [${reasons.join(", ")}]${ci}`) };
      return input.waiver === undefined ? blocked : applyWaiver(blocked, input.waiver).gate;
    }
    const description = ledger === ReviewState.Partial ? nameFiles("passed, partial review: not reviewed ", failedPaths) : `passed${ci}`;
    return { state: GateState.Passed, headSha, reasons, counts, blockingFindings, status: statusOf(CommitStatusState.Success, ledger === ReviewState.Partial ? clip(`${description}${ci}`) : description) };
  } catch (error) {
    return errorVerdict(headSha, `gate error: ${error instanceof Error ? error.message : String(error)}`);
  }
}
