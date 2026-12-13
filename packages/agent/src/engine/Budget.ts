/** The budget, judged in one place: which allowance a turn has used up, and how long it has run. */

import type { AiBudgetRemaining } from "../events/Kinds";
import { decimalAdd } from "../records/Money";
import type { AiDecimal } from "../records/Money";
import { AiBudgetDimension, aiTurnSpendBudgetedTokens } from "../records/Context";
import type { AiAgentContext } from "../records/Context";

/**
 * How long a process has held the turn: its age, less the time it waited for a person to answer an approval or a question
 * (those waits are not spending).
 */
export function elapsedSeconds(context: AiAgentContext, now: Date): number {
  return Math.max(0, (now.getTime() - context.turn.startedAt.getTime()) / 1000 - context.turn.spend.heldMs / 1000);
}

/**
 * What is left of `maxCostUsd`, when the budget has one, as a decimal string (`"0"` when spent). The limit is a float and
 * the spend a decimal string (`records/Money`); the limit is written to twelve places, which no price needs more of.
 */
export function costLeft(context: AiAgentContext): AiDecimal | null {
  const limit = context.budget.maxCostUsd;
  if (limit === null || limit === undefined) {
    return null;
  }
  const spent = context.turn.spend.costUsd ?? "0";
  const left = decimalAdd(limit.toFixed(12), spent.startsWith("-") ? spent.slice(1) : `-${spent}`);
  return left.startsWith("-") ? "0" : left;
}

/**
 * The first allowance the turn has used up, in the order steps, tokens, cost, seconds; or none. `steps: false` leaves
 * steps out: what the graph checks before a model call mid-pass.
 */
export function exhaustedBy(
  context: AiAgentContext,
  now: Date,
  options: { steps?: boolean } = {},
): AiBudgetDimension | null {
  const checkSteps = options.steps ?? true;
  const budget = context.budget;
  const spend = context.turn.spend;
  if (checkSteps && budget.maxSteps !== null && spend.steps >= budget.maxSteps) {
    return AiBudgetDimension.Steps;
  }
  if (budget.maxTotalTokens !== null && aiTurnSpendBudgetedTokens(spend, budget) >= budget.maxTotalTokens) {
    return AiBudgetDimension.Tokens;
  }
  if (spend.costUsd !== null && costLeft(context) === "0") {
    return AiBudgetDimension.Cost;
  }
  if (budget.maxSeconds !== null && elapsedSeconds(context, now) >= budget.maxSeconds) {
    return AiBudgetDimension.Seconds;
  }
  return null;
}

/** What is left of the turn's steps, tokens and seconds, and of its cost when the budget has a limit. */
export function budgetRemaining(context: AiAgentContext, now: Date): AiBudgetRemaining {
  const budget = context.budget;
  const spend = context.turn.spend;
  return {
    steps: budget.maxSteps === null ? null : Math.max(0, budget.maxSteps - spend.steps),
    tokens:
      budget.maxTotalTokens === null
        ? null
        : Math.max(0, budget.maxTotalTokens - aiTurnSpendBudgetedTokens(spend, budget)),
    seconds: budget.maxSeconds === null ? null : Math.max(0, budget.maxSeconds - elapsedSeconds(context, now)),
    costUsd: costLeft(context),
  };
}
