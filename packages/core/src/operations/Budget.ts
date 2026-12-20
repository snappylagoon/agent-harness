import { roughTextTokens } from "../Tokens";


export type SummaryBudget = {
  readonly ratio: number;
  readonly min: number;
  readonly max: number;
};

export const COMPACTION_BUDGET: SummaryBudget = Object.freeze({ ratio: 0.25, min: 300, max: 6000 });

export const TURN_SUMMARY_BUDGET: SummaryBudget = Object.freeze({ ratio: 0.2, min: 60, max: 800 });

export const BUDGET_TOLERANCE = 1.5;

export function summaryBudget(input: { readonly sourceTokens: number } & SummaryBudget): number {
  const wanted = Math.round(input.sourceTokens * input.ratio);
  return Math.min(input.max, Math.max(input.min, wanted), Math.max(1, input.sourceTokens));
}

export function budgetCeiling(target: number): number {
  return Math.ceil(target * BUDGET_TOLERANCE);
}

export function outputTokensFor(target: number, modelMax?: number | null): number {
  const wanted = target * 2 + 512;
  return modelMax === undefined || modelMax === null ? wanted : Math.min(modelMax, wanted);
}

export type BudgetOptions = {
  readonly targetTokens?: number;
  readonly budget?: Partial<SummaryBudget>;
};

export function targetFor(
  source: string,
  options: BudgetOptions,
  defaults: SummaryBudget,
): { readonly target: number; readonly sourceTokens: number } | string {
  const sourceTokens = roughTextTokens(source);
  if (options.targetTokens !== undefined) {
    if (!Number.isInteger(options.targetTokens) || options.targetTokens < 1) {
      return "target_tokens is a whole number, one or more";
    }
    return { target: options.targetTokens, sourceTokens };
  }
  const shape = { ...defaults, ...options.budget };
  if (!(shape.ratio > 0) || !Number.isFinite(shape.ratio) || !(shape.min >= 1) || !(shape.max >= shape.min)) {
    return "budget is a ratio above zero, a min of one or more, and a max not below the min";
  }
  return { target: summaryBudget({ sourceTokens, ...shape }), sourceTokens };
}

export function measured(text: string, target: number): { readonly tokens: number; readonly overBudget: boolean } {
  const tokens = roughTextTokens(text);
  return { tokens, overBudget: tokens > budgetCeiling(target) };
}

export function oversizeProblem(text: string, target: number, final: boolean): string | null {
  const { tokens, overBudget } = measured(text, target);
  if (!overBudget || final) {
    return null;
  }
  return (
    `the summary is about ${tokens} tokens, over the limit of ${budgetCeiling(target)} (aim for about ${target}): ` +
    "make it shorter by dropping the least needed detail, and keep every identifier and quoted rule"
  );
}
