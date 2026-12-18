import type { AnchorSide } from "../../../packages/plugin-code-review/src/Anchor";
import type { FiledFinding } from "../../../packages/plugin-code-review/src/Finding";
import type { FileStatus, FindingCategory, FindingSeverity } from "../../../packages/plugin-code-review/src/Names";
import type { Judgement, VerdictEntry } from "../../../packages/plugin-code-review/src/Verify";

/** The kind of bug a case is about. */
export const EvalGroup = {
  Correctness: "correctness",
  Security: "security",
  Concurrency: "concurrency",
  RemovedBehavior: "removed_behavior",
  PreExisting: "pre_existing",
} as const;
export type EvalGroup = (typeof EvalGroup)[keyof typeof EvalGroup];

/** Flag: the diff holds a real bug the review must block. Clean: the twin, which must not be blocked. */
export const EvalKind = { Flag: "flag", Clean: "clean" } as const;
export type EvalKind = (typeof EvalKind)[keyof typeof EvalKind];

/** The funnel stages of a known bug, in the order a finding passes them. The only home of these strings. */
export const EvalStage = {
  Found: "found",
  Anchored: "anchored",
  SurvivedFilter: "survived_filter",
  SurvivedVerify: "survived_verify",
  BlockedGate: "blocked_gate",
} as const;
export type EvalStage = (typeof EvalStage)[keyof typeof EvalStage];
export const EVAL_STAGES: readonly EvalStage[] = [EvalStage.Found, EvalStage.Anchored, EvalStage.SurvivedFilter, EvalStage.SurvivedVerify, EvalStage.BlockedGate];

/** What a Flag case knows about its bug. */
export interface FlagExpectation {
  readonly path: string;
  readonly category: FindingCategory;
  /** The known-bug range, in the lines of `side` (new file lines; old file lines for a removed line). */
  readonly startLine: number;
  readonly endLine: number;
  readonly side: typeof AnchorSide.New | typeof AnchorSide.Old;
  /** The buggy line as the model quotes it in `existing_code`. */
  readonly quote: string;
  /** The severity the scripted model files it with. */
  readonly severity: FindingSeverity;
}

interface CaseBase {
  readonly id: string;
  readonly group: EvalGroup;
  readonly pairId: string;
  readonly file: { readonly path: string; readonly status: FileStatus; readonly size: number };
  /** The unified diff of this one file, with `@@` hunk headers. */
  readonly diff: string;
  readonly fileContent?: string;
}
export interface FlagCase extends CaseBase {
  readonly kind: typeof EvalKind.Flag;
  readonly expect: FlagExpectation;
}
export interface CleanCase extends CaseBase {
  readonly kind: typeof EvalKind.Clean;
}
export type EvalCase = FlagCase | CleanCase;

export type ScriptedModel = (c: EvalCase) => { readonly findings: readonly FiledFinding[] };
export type ScriptedVerifier = (c: EvalCase, finding: FiledFinding, index: number) => VerdictEntry;
/** A judgement for the conservative filter, or undefined for none (the finding is kept). */
export type ScriptedJudge = (c: EvalCase, finding: FiledFinding, index: number) => Judgement | undefined;

export interface Pipeline {
  readonly model: ScriptedModel;
  readonly verifier: ScriptedVerifier;
  readonly judge: ScriptedJudge;
}

export interface EvalRow {
  readonly id: string;
  readonly kind: EvalKind;
  readonly group: EvalGroup;
  readonly pairId: string;
  /** Flag cases only; all false for a Clean case. */
  readonly reached: Readonly<Record<EvalStage, boolean>>;
  /** The first stage a Flag case did not reach; null when it reached them all and for a Clean case. */
  readonly lostAt: EvalStage | null;
  /** Clean cases only: the gate blocked on a finding. */
  readonly falsePositive: boolean;
}

export interface EvalFunnel {
  readonly rows: readonly EvalRow[];
  readonly totals: {
    readonly flagCases: number;
    readonly cleanCases: number;
    /** Flag cases that reached each stage. */
    readonly stages: Readonly<Record<EvalStage, number>>;
    /** Clean cases the gate blocked. */
    readonly falsePositives: number;
  };
}
