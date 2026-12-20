import { z } from "zod";

import type { AiCallError } from "../Errors";
import { isAiCallError } from "../generation/Result";
import { TURN_SUMMARY_BUDGET, measured, outputTokensFor, oversizeProblem, targetFor } from "./Budget";
import type { BudgetOptions } from "./Budget";
import { structured } from "./Call";
import type { AiOperationOptions } from "./Call";
import type { AiOperationInput } from "./Inputs";
import { TURN_SUMMARY_PROMPT, systemOf } from "./Prompts";
import { AiTurnSummarySchema } from "./Results";
import type { AiTurnSummary } from "./Results";
import { callerOf, conversationOf, readingOf, refused } from "./Support";
import { AiErrorCode } from "../ErrorCodes";


const TurnSummaryShape = z.object({ summary: z.string() });

export type TurnSummaryOptions = AiOperationOptions &
  BudgetOptions & {
    readonly guidance?: string;
  };

export async function turnSummary(
  address: string,
  input: AiOperationInput,
  options: TurnSummaryOptions = {},
): Promise<AiTurnSummary | AiCallError> {
  const read = conversationOf(input, readingOf(options));
  if (isAiCallError(read)) {
    return read;
  }
  const budget = targetFor(read.text, options, TURN_SUMMARY_BUDGET);
  if (typeof budget === "string") {
    return refused(AiErrorCode.InvalidRequest, budget);
  }
  const target = budget.target;
  const system = systemOf(options.prompt, TURN_SUMMARY_PROMPT, {
    target_tokens: String(target),
    guidance: options.guidance ? ` ${options.guidance}` : "",
  });
  if (isAiCallError(system)) {
    return system;
  }
  const who = callerOf([input], options.caller);
  const answered = await structured(address, `<conversation>\n${read.text}\n</conversation>`, TurnSummaryShape, {
    system,
    defaults: { maxOutputTokens: outputTokensFor(target) },
    client: options.client,
    unescape: ["summary"],
    check: (found, final) => {
      const text = found.summary.trim();
      return text ? oversizeProblem(text, target, final) : "the summary is empty";
    },
    caller: who,
    stop: options.stop,
    settings: options.settings,
  });
  if (isAiCallError(answered)) {
    return answered;
  }
  const text = answered.value.summary.trim();
  return AiTurnSummarySchema.parse({
    text,
    targetTokens: target,
    ...measured(text, target),
    usage: answered.usage,
    address: answered.address,
    caller: who,
  });
}
