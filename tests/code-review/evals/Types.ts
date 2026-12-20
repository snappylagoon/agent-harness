import type { AnchorSide } from "../../../packages/plugin-code-review/src/Anchor";
import type { FiledFinding } from "../../../packages/plugin-code-review/src/Finding";
import type { FileStatus, FindingCategory, FindingSeverity } from "../../../packages/plugin-code-review/src/Names";
import type { Judgement, VerdictEntry } from "../../../packages/plugin-code-review/src/Verify";

export const EvalGroup = {
  Correctness: "correctness",
  Security: "security",
  Concurrency: "concurrency",
  RemovedBehavior: "removed_behavior",
  PreExisting: "pre_existing",
} as const;
export type EvalGroup = (typeof EvalGroup)[keyof typeof EvalGroup];

export const EvalKind = { Flag: "flag", Clean: "clean" } as const;
export type EvalKind = (typeof EvalKind)[keyof typeof EvalKind];

export const EvalStage = {
  Found: "found",
  Anchored: "anchored",
  SurvivedFilter: "survived_filter",
  SurvivedVerify: "survived_verify",
  BlockedGate: "blocked_gate",
} as const;
export type EvalStage = (typeof EvalStage)[keyof typeof EvalStage];
export const EVAL_STAGES: readonly EvalStage[] = [EvalStage.Found, EvalStage.Anchored, EvalStage.SurvivedFilter, EvalStage.SurvivedVerify, EvalStage.BlockedGate];

export interface FlagExpectation {
  readonly path: string;
  readonly category: FindingCategory;
  readonly startLine: number;
  readonly endLine: number;
  readonly side: typeof AnchorSide.New | typeof AnchorSide.Old;
  readonly quote: string;
  readonly severity: FindingSeverity;
}

interface CaseBase {
  readonly id: string;
  readonly group: EvalGroup;
  readonly pairId: string;
  readonly file: { readonly path: string; readonly status: FileStatus; readonly size: number };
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
  readonly reached: Readonly<Record<EvalStage, boolean>>;
  readonly lostAt: EvalStage | null;
  readonly falsePositive: boolean;
}

export interface EvalFunnel {
  readonly rows: readonly EvalRow[];
  readonly totals: {
    readonly flagCases: number;
    readonly cleanCases: number;
    readonly stages: Readonly<Record<EvalStage, number>>;
    readonly falsePositives: number;
  };
}
