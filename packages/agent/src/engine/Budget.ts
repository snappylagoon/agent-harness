
import type { AiBudgetRemaining } from "../events/Kinds";
import { decimalAdd } from "../records/Money";
import type { AiDecimal } from "../records/Money";
import { AiBudgetDimension, aiTurnSpendBudgetedTokens } from "../records/Context";
import type { AiAgentContext } from "../records/Context";

export function elapsedSeconds(context: AiAgentContext, now: Date): number {
  return Math.max(0, (now.getTime() - context.turn.startedAt.getTime()) / 1000 - context.turn.spend.heldMs / 1000);
}

export function costLeft(context: AiAgentContext): AiDecimal | null {
  const limit = context.budget.maxCostUsd;
  if (limit === null || limit === undefined) {
    return null;
  }
  const spent = context.turn.spend.costUsd ?? "0";
  const left = decimalAdd(limit.toFixed(12), spent.startsWith("-") ? spent.slice(1) : `-${spent}`);
  return left.startsWith("-") ? "0" : left;
}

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

/** The soft limit: the turn may go on, but it must stop using tools and write what it found. */
export function wrapUpReached(context: AiAgentContext, now: Date): boolean {
  const limit = context.budget.wrapUpSeconds;
  return limit !== null && limit !== undefined && elapsedSeconds(context, now) >= limit;
}

export const WRAP_UP_TEXT =
  "Your time is up. Tools are no longer available. Do not call any tool. Write your final answer now: summarise everything you found so far, say what you did not get to, and give your conclusion.";
