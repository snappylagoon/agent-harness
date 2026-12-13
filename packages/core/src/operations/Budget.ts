import { roughTextTokens } from "../Tokens";

/**
 * How long a summary may be: a token budget computed from what is summarised, told to the model, and checked with a
 * tolerance. A summary is never cut to fit (`Summarize.ts`, `TurnSummary.ts`): over the tolerance the model is asked once
 * to tighten it, and if it is still over it is kept whole and flagged.
 *
 * Tokens are the rough count (`roughTextTokens`): a size to aim at, not an invoice.
 */

/** The shape of a budget: a share of the source, between a floor and a ceiling. */
export type SummaryBudget = {
  /** Share of the source's tokens the summary aims at. */
  readonly ratio: number;
  /** The least a summary aims at, however small the source. */
  readonly min: number;
  /** The most a summary aims at, however large the source. */
  readonly max: number;
};

/** The conversation compacted into a checkpoint. */
export const COMPACTION_BUDGET: SummaryBudget = Object.freeze({ ratio: 0.25, min: 300, max: 6000 });

/** One turn condensed for search. */
export const TURN_SUMMARY_BUDGET: SummaryBudget = Object.freeze({ ratio: 0.2, min: 60, max: 800 });

/** A summary of up to this many times its target is accepted; above it the model is asked once to tighten it. */
export const BUDGET_TOLERANCE = 1.5;

/**
 * The tokens aimed at for a source of `sourceTokens`: `clamp(round(sourceTokens x ratio), min, max)`, and never more than the
 * source itself (a summary told to be longer than what it summarises was seen live: a 157 token chat got a target of 273).
 * The floor `min` therefore applies only to a source larger than it; a smaller one is aimed at its own size, at least 1.
 */
export function summaryBudget(input: { readonly sourceTokens: number } & SummaryBudget): number {
  const wanted = Math.round(input.sourceTokens * input.ratio);
  return Math.min(input.max, Math.max(input.min, wanted), Math.max(1, input.sourceTokens));
}

/** The most tokens a summary may be before it is called over budget: `ceil(target x 1.5)`. */
export function budgetCeiling(target: number): number {
  return Math.ceil(target * BUDGET_TOLERANCE);
}

/**
 * The output cap of the call that writes a summary of `target` tokens: `min(modelMax, 2 x target + 512)`. It is a stop for a
 * runaway, not the size check (that is the ceiling, `budgetCeiling`): live, Sonnet 5.5 wrote more than 2.4 x a target of 275
 * (the old cap of 669 cut 3 of 7 summaries) while Haiku 4.5 stayed at 0.95 to 1.05 x; 2 x + 512 gives 1,062 for 275, the
 * "about 1,000" the live report asked for. A model that still fills it gets one retry with the cap doubled (`structured`).
 */
export function outputTokensFor(target: number, modelMax?: number | null): number {
  const wanted = target * 2 + 512;
  return modelMax === undefined || modelMax === null ? wanted : Math.min(modelMax, wanted);
}

/** What a summary operation is told about its budget: an exact target, or the shape to compute it with. */
export type BudgetOptions = {
  /** The tokens to aim at, in place of one computed from the source. */
  readonly targetTokens?: number;
  /** The ratio, floor and ceiling the target is computed with (default: the operation's own). */
  readonly budget?: Partial<SummaryBudget>;
};

/**
 * The target for `source`: `targetTokens` when the caller gave it, else the budget (the operation's default with the
 * caller's `budget` over it) applied to the rough token count of `source`. A bad value is said in words, not thrown.
 */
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

/** How `text` measures against `target`: its rough tokens, and whether they are above the ceiling. */
export function measured(text: string, target: number): { readonly tokens: number; readonly overBudget: boolean } {
  const tokens = roughTextTokens(text);
  return { tokens, overBudget: tokens > budgetCeiling(target) };
}

/**
 * What is wrong with a summary's size, in the words of the one request to tighten it, or `null`. On the `final` attempt
 * (after that request) an over-budget summary is let through: it is kept whole and flagged, never cut and never an error.
 */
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
