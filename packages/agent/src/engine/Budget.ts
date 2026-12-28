
import { aiMessageText } from "@agent-harness/core/Authoring";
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

/** The time limit that stops the turn; null when there is none, or when the limit only asks for a summary. */
export function hardSeconds(context: AiAgentContext): number | null {
  return context.budget.softSeconds === true ? null : context.budget.maxSeconds;
}

export const TIME_LIMIT_TEXT =
  "You have reached your time limit. Tool calls are now disabled for this session. Do not start new work or call any tool. Reply now with a summary: what you did and found, what is unfinished, and what you would do next.";

/** A soft time limit has asked this turn to sum up. */
export function timeLimitAsked(context: AiAgentContext): boolean {
  return context.turn.messages.some((message) => aiMessageText(message) === TIME_LIMIT_TEXT);
}

/** True once, at the first model call after a soft time limit has passed. */
export function timeLimitDue(context: AiAgentContext, now: Date): boolean {
  const { softSeconds, maxSeconds } = context.budget;
  return softSeconds === true && maxSeconds !== null && elapsedSeconds(context, now) >= maxSeconds && !timeLimitAsked(context);
}

/** True once a soft `maxSeconds` limit has passed or steered this turn. */
export function softTimeLimitReached(context: AiAgentContext, now: Date): boolean {
  const { softSeconds, maxSeconds } = context.budget;
  return (softSeconds === true && maxSeconds !== null && elapsedSeconds(context, now) >= maxSeconds) || timeLimitAsked(context);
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
  const stopSeconds = hardSeconds(context);
  if (stopSeconds !== null && elapsedSeconds(context, now) >= stopSeconds) {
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
  if (context.budget.toolsDisabled === true || softTimeLimitReached(context, now)) {
    return true;
  }
  const limit = context.budget.wrapUpSeconds;
  return limit !== null && limit !== undefined && elapsedSeconds(context, now) >= limit;
}

export const TIME_UP_TOOL_REFUSAL = "the time for this turn is up: tools are off, write your final answer now";

export const WRAP_UP_TEXT =
  "Your time is up. Tools are no longer available. Do not call any tool. Write your final answer now: summarise everything you found so far, say what you did not get to, and give your conclusion.";
