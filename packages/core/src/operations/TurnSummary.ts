import { z } from "zod";

import type { AiCallError } from "../Errors";
import { isAiCallError } from "../generation/Result";
import { TURN_SUMMARY_BUDGET, measured, outputTokensFor, oversizeProblem, targetFor } from "./Budget";
import type { BudgetOptions } from "./Budget";
import { structured } from "./Call";
import type { AiOperationOptions } from "./Call";
import { FactItemShape, factRules } from "./Facts";
import type { FactItem, FactRuleOptions, FactRules } from "./Facts";
import { AiOperationInputError, messagesOf, neutral, transcript } from "./Inputs";
import type { AiOperationInput } from "./Inputs";
import { OPERATIONS } from "./Names";
import { addedUsage, partsThatFit } from "./Parts";
import { TURN_SUMMARY_MEMORIES_RULE, TURN_SUMMARY_PROMPT, TURN_SUMMARY_UPDATE_RULE, systemOf } from "./Prompts";
import { AiTurnSummarySchema } from "./Results";
import type { AiTurnSummary } from "./Results";
import { callerOf, readingOf, refused } from "./Support";
import type { AiUsage } from "../generation/Result";
import { AiErrorCode } from "../ErrorCodes";
import { promptTokens } from "../Tokens";


type TurnAnswer = { summary: string; memories?: FactItem[] };

const SummaryOnlyShape: z.ZodType<TurnAnswer> = z.object({ summary: z.string() });
const SummaryAndMemoriesShape: z.ZodType<TurnAnswer> = z.object({
  summary: z.string(),
  memories: z.array(FactItemShape).default(() => []),
});

export type TurnSummaryOptions = AiOperationOptions &
  BudgetOptions & {
    readonly guidance?: string;
    /** The stored summary of this running turn. The input then holds only the steps after it. */
    readonly previousSummary?: string | null;
    /** The rules of `memory.extract`. Absent or null: the call asks for the summary only. */
    readonly memories?: FactRuleOptions | null;
    /** Provider tokens for one local token. A call that would not fit reads the turn in parts. */
    readonly tokenFactor?: number;
  };

export async function turnSummary(
  address: string,
  input: AiOperationInput,
  options: TurnSummaryOptions = {},
): Promise<AiTurnSummary | AiCallError> {
  let messages;
  try {
    messages = messagesOf(input);
  } catch (error) {
    if (error instanceof AiOperationInputError) {
      return refused(AiErrorCode.InvalidRequest, error.message);
    }
    throw error;
  }
  const reading = readingOf(options);
  const read = transcript(messages, reading);
  const previous = (options.previousSummary ?? "").trim();
  const budget = targetFor(read, options, TURN_SUMMARY_BUDGET);
  if (typeof budget === "string") {
    return refused(AiErrorCode.InvalidRequest, budget);
  }
  // An update carries the whole record so far: its size is on top of the share of the new steps.
  const target =
    previous && options.targetTokens === undefined
      ? Math.min(options.budget?.max ?? TURN_SUMMARY_BUDGET.max, budget.target + promptTokens(previous))
      : budget.target;
  const summarySystem = systemOf(options.prompt, TURN_SUMMARY_PROMPT, {
    target_tokens: String(target),
    guidance: options.guidance ? ` ${options.guidance}` : "",
  });
  if (isAiCallError(summarySystem)) {
    return summarySystem;
  }
  let rules: FactRules | null = null;
  if (options.memories) {
    const made = factRules(messages, { redact: options.redact, ...options.memories });
    if (isAiCallError(made)) {
      return made;
    }
    rules = made;
  }
  const systemAfter = (soFar: string): string =>
    [
      summarySystem,
      ...(soFar ? [TURN_SUMMARY_UPDATE_RULE] : []),
      ...(rules === null ? [] : [TURN_SUMMARY_MEMORIES_RULE, rules.system]),
    ].join("\n\n");
  const who = callerOf([input], options.caller);
  const memoryTokens = rules === null ? 0 : Number(OPERATIONS["memory.extract"].defaults.maxOutputTokens ?? 0);
  const maxOutputTokens = outputTokensFor(target) + memoryTokens;
  // A turn too large for the model is read in parts: each part updates the summary of the parts before it.
  const parts = await partsThatFit(address, messages, {
    client: options.client,
    reading,
    reply: maxOutputTokens,
    fixedTokens: promptTokens(`${systemAfter(previous || "update")}\n${rules?.blocks ?? ""}`) + Math.max(target, promptTokens(previous)),
    tokenFactor: options.tokenFactor,
  });
  let soFar = previous;
  let usage: AiUsage | null = null;
  let answeredBy = address;
  const found: FactItem[] = [];
  for (const part of parts) {
    const previousBlock = soFar
      ? `<previous_summary>\n${neutral(options.redact ? options.redact(soFar) : soFar)}\n</previous_summary>\n\n`
      : "";
    const user = `${rules?.blocks ?? ""}${previousBlock}<conversation>\n${part}\n</conversation>`;
    const answered = await structured(address, user, rules === null ? SummaryOnlyShape : SummaryAndMemoriesShape, {
      system: systemAfter(soFar),
      defaults: { maxOutputTokens },
      client: options.client,
      unescape: ["summary"],
      check: (reply, final) => {
        const text = reply.summary.trim();
        if (!text) {
          return "the summary is empty";
        }
        // A bad memory earns one correction. It never costs the summary: the last reply loses that memory only.
        const memory = final ? null : rules?.problem(reply.memories ?? []);
        return memory ?? oversizeProblem(text, target, final);
      },
      caller: who,
      stop: options.stop,
      settings: options.settings,
    });
    if (isAiCallError(answered)) {
      return answered;
    }
    soFar = answered.value.summary.trim();
    found.push(...(answered.value.memories ?? []));
    usage = addedUsage(usage, answered.usage);
    answeredBy = answered.address;
  }
  return AiTurnSummarySchema.parse({
    text: soFar,
    targetTokens: target,
    ...measured(soFar, target),
    ...(rules === null ? {} : { memories: rules.keep(found.filter((item) => rules.problem([item]) === null)) }),
    usage,
    address: answeredBy,
    caller: who,
  });
}
