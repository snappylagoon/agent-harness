/**
 * Depth settings: what each review depth turns on. Pure data and three small pure functions, no I/O.
 * The table follows section 2 of docs/specs/2026-12-17-pr-review-merge-gate-keep-list.md.
 * Angle `focus` lines are data for the planner, not prompt text (the reviewer prompt text is a later step).
 */
import { DEFAULT_REVIEW_DEPTH, ReviewDepth } from "./Names";

/** What the reviewer may use besides the diff: nothing, read files and grep, or also callers. */
export const ReviewTools = { None: "none", Read: "read", ReadCallers: "read_callers" } as const;
export type ReviewTools = (typeof ReviewTools)[keyof typeof ReviewTools];

/** Which inputs the gate reads: ledger and severity only, plus CI status and size, plus risky paths and staleness. */
export const GateRules = { LedgerSeverity: "ledger_severity", PlusCiSize: "plus_ci_size", PlusRiskyStale: "plus_risky_stale" } as const;
export type GateRules = (typeof GateRules)[keyof typeof GateRules];

/** The id of one reviewer angle (a snake_case name). */
export const ReviewAngleId = {
  Diff: "diff",
  Logic: "logic",
  ErrorHandling: "error_handling",
  Concurrency: "concurrency",
  Security: "security",
  Conventions: "conventions",
  RemovedBehavior: "removed_behavior",
  CrossFile: "cross_file",
  LanguagePitfalls: "language_pitfalls",
} as const;
export type ReviewAngleId = (typeof ReviewAngleId)[keyof typeof ReviewAngleId];

/** One angle of a review: an id and ONE line of focus. */
export interface ReviewAngle {
  readonly id: string;
  readonly focus: string;
}

const angle = (id: ReviewAngleId, focus: string): ReviewAngle => ({ id, focus });

const DIFF = angle(ReviewAngleId.Diff, "the whole diff in one pass");
const LOGIC = angle(ReviewAngleId.Logic, "wrong conditions, off-by-one, bad state transitions");
const ERROR_HANDLING = angle(ReviewAngleId.ErrorHandling, "swallowed errors, missing failure paths, bad cleanup");
const CONCURRENCY = angle(ReviewAngleId.Concurrency, "races, ordering, shared state, stale events");
const SECURITY = angle(ReviewAngleId.Security, "injection, secrets, missing authorization checks");
const CONVENTIONS = angle(ReviewAngleId.Conventions, "the repository rules and the patterns of the surrounding code");
const REMOVED_BEHAVIOR = angle(ReviewAngleId.RemovedBehavior, "behavior the diff removes that something still needs");
const CROSS_FILE = angle(ReviewAngleId.CrossFile, "callers and callees outside the diff that the change breaks");
const LANGUAGE_PITFALLS = angle(ReviewAngleId.LanguagePitfalls, "known traps of the language and the runtime");

/**
 * Starting token caps per depth. They are starting values, not measured.
 * A review at or over its cap stops, and the ledger says so.
 */
export const QUICK_TOKEN_CAP = 50_000;
export const STANDARD_TOKEN_CAP = 200_000;
export const DEEP_TOKEN_CAP = 600_000;

export interface DepthSettings {
  readonly angles: readonly ReviewAngle[];
  readonly maxRounds: number;
  /** A final sweep pass after the last round. */
  readonly sweep: boolean;
  readonly tools: ReviewTools;
  /** The conservative filter: remove only what the diff proves wrong. */
  readonly filter: boolean;
  /** Drop a critical or high finding only if refuted. */
  readonly verifier: boolean;
  readonly evidencePack: boolean;
  readonly adversary: boolean;
  readonly obligationPass: boolean;
  /** Undefined: no judge model. True (deep): an independent judge model is allowed, not required. */
  readonly judge?: boolean;
  /** Review new commits only. On at every depth. */
  readonly incremental: true;
  readonly tokenCap: number;
  readonly gateRules: GateRules;
}

export const DEPTH_SETTINGS: Readonly<Record<ReviewDepth, DepthSettings>> = {
  [ReviewDepth.Quick]: {
    angles: [DIFF],
    maxRounds: 1,
    sweep: false,
    tools: ReviewTools.None,
    filter: false,
    verifier: false,
    evidencePack: false,
    adversary: false,
    obligationPass: false,
    incremental: true,
    tokenCap: QUICK_TOKEN_CAP,
    gateRules: GateRules.LedgerSeverity,
  },
  [ReviewDepth.Standard]: {
    angles: [LOGIC, ERROR_HANDLING, CONCURRENCY, SECURITY, CONVENTIONS],
    maxRounds: 2,
    sweep: false,
    tools: ReviewTools.Read,
    filter: true,
    verifier: false,
    evidencePack: false,
    adversary: false,
    obligationPass: false,
    incremental: true,
    tokenCap: STANDARD_TOKEN_CAP,
    gateRules: GateRules.PlusCiSize,
  },
  [ReviewDepth.Deep]: {
    angles: [LOGIC, ERROR_HANDLING, SECURITY, REMOVED_BEHAVIOR, CROSS_FILE, LANGUAGE_PITFALLS],
    maxRounds: 3,
    sweep: true,
    tools: ReviewTools.ReadCallers,
    filter: true,
    verifier: true,
    evidencePack: true,
    adversary: true,
    obligationPass: true,
    judge: true,
    incremental: true,
    tokenCap: DEEP_TOKEN_CAP,
    gateRules: GateRules.PlusRiskyStale,
  },
};

export const settingsFor = (depth: ReviewDepth): DepthSettings => DEPTH_SETTINGS[depth];

/** Reads a depth from free text (trim, lower case). Empty or unknown text gives the default depth. */
export const parseDepth = (text: string | undefined | null): ReviewDepth => {
  const word = (text ?? "").trim().toLowerCase();
  return Object.values(ReviewDepth).find((depth) => depth === word) ?? DEFAULT_REVIEW_DEPTH;
};

/** Whether another round may start: under the round limit, and the last round (if any) added something. */
export const nextRoundAllowed = (depth: ReviewDepth, roundsDone: number, lastRoundNewFindings: number): boolean => {
  if (roundsDone >= settingsFor(depth).maxRounds) return false;
  return roundsDone < 1 || lastRoundNewFindings > 0;
};

/** True while under the cap. At or over the cap the review stops and the ledger says so. */
export const withinTokenCap = (depth: ReviewDepth, tokensUsed: number): boolean => tokensUsed < settingsFor(depth).tokenCap;
