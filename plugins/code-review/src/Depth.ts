import { DEFAULT_REVIEW_DEPTH, ReviewDepth } from "./Names";

export const ReviewTools = { None: "none", Read: "read", ReadCallers: "read_callers" } as const;
export type ReviewTools = (typeof ReviewTools)[keyof typeof ReviewTools];

export const GateRules = { LedgerSeverity: "ledger_severity", PlusCiSize: "plus_ci_size", PlusRiskyStale: "plus_risky_stale" } as const;
export type GateRules = (typeof GateRules)[keyof typeof GateRules];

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

export const QUICK_TOKEN_CAP = 50_000;
export const STANDARD_TOKEN_CAP = 200_000;
export const DEEP_TOKEN_CAP = 600_000;

export interface DepthSettings {
  readonly angles: readonly ReviewAngle[];
  readonly maxRounds: number;
  readonly sweep: boolean;
  readonly tools: ReviewTools;
  readonly filter: boolean;
  readonly verifier: boolean;
  readonly evidencePack: boolean;
  readonly adversary: boolean;
  readonly obligationPass: boolean;
  readonly judge?: boolean;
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

export const parseDepth = (text: string | undefined | null): ReviewDepth => {
  const word = (text ?? "").trim().toLowerCase();
  return Object.values(ReviewDepth).find((depth) => depth === word) ?? DEFAULT_REVIEW_DEPTH;
};

export const nextRoundAllowed = (depth: ReviewDepth, roundsDone: number, lastRoundNewFindings: number): boolean => {
  if (roundsDone >= settingsFor(depth).maxRounds) return false;
  return roundsDone < 1 || lastRoundNewFindings > 0;
};

export const withinTokenCap = (depth: ReviewDepth, tokensUsed: number): boolean => tokensUsed < settingsFor(depth).tokenCap;
