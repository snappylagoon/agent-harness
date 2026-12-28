import { z } from "zod";

import type { AiCallError } from "../Errors";
import { isAiCallError } from "../generation/Result";
import { COMPACTION_BUDGET, measured, outputTokensFor, oversizeProblem, targetFor } from "./Budget";
import type { BudgetOptions } from "./Budget";
import { structured } from "./Call";
import type { AiOperationOptions } from "./Call";
import { AiOperationInputError, idOf, messagesOf, neutral, transcript } from "./Inputs";
import { AiRole, aiMessageModelText } from "../Messages";
import type { AiMessage } from "../Messages";
import { promptTokens } from "../Tokens";
import type { AiOperationInput } from "./Inputs";
import { SUMMARIZE_PROMPT, SUMMARIZE_UPDATE_RULE, systemOf } from "./Prompts";
import { AiSummarySchema } from "./Results";
import type { AiSummary } from "./Results";
import { callerOf, readingOf, refused } from "./Support";
import { AiErrorCode } from "../ErrorCodes";


const SummaryShape = z.object({
  summary: z.string(),
  left_out: z.string().default(""),
  keep_messages: z.array(z.string()).default(() => []),
});

const MIN_TEXT_TARGET = 100;

export type SummarizeOptions = AiOperationOptions &
  BudgetOptions & {
    readonly keepRecent?: number;
    readonly previousSummary?: string | null;
    readonly keep?: string | null;
    readonly updateRule?: string | null;
    readonly carried?: readonly AiMessage[];
  };

export async function summarize(
  address: string,
  input: AiOperationInput,
  options: SummarizeOptions = {},
): Promise<AiSummary | AiCallError> {
  const keepRecent = options.keepRecent ?? 0;
  if (!Number.isInteger(keepRecent) || keepRecent < 0) {
    return refused(AiErrorCode.InvalidRequest, "keep_recent is zero or more");
  }
  let messages;
  try {
    messages = messagesOf(input);
  } catch (error) {
    if (error instanceof AiOperationInputError) {
      return refused(AiErrorCode.InvalidRequest, error.message);
    }
    throw error;
  }
  const covered = keepRecent ? messages.slice(0, Math.max(0, messages.length - keepRecent)) : messages;
  if (covered.length === 0) {
    return refused(AiErrorCode.NothingToSummarize,
      `there are ${messages.length} messages and ${keepRecent} are to be kept as they are`,
    );
  }
  const previous = (options.previousSummary ?? "").trim();
  const previousBlock = previous
    ? `<previous_summary>\n${neutral(options.redact ? options.redact(previous) : previous)}\n</previous_summary>\n\n`
    : "";
  const carried = (options.carried ?? []).filter((message) => message.role === AiRole.USER && message.id !== null);
  const read = transcript([...carried, ...covered], readingOf(options));
  const budget = targetFor(`${previousBlock}${read}`, options, COMPACTION_BUDGET);
  if (typeof budget === "string") {
    return refused(AiErrorCode.InvalidRequest, budget);
  }
  const spanUsers = covered.filter((message) => message.role === AiRole.USER && message.id !== null);
  const userMessages = [...carried, ...spanUsers];
  const userIds = new Set(userMessages.map((message) => message.id as string));
  const latest = spanUsers.at(-1) ?? null;
  const latestTokens = latest === null ? 0 : promptTokens(aiMessageModelText(latest));
  const total = budget.target;
  const target = Math.max(Math.min(total, MIN_TEXT_TARGET), total - latestTokens);
  const system = systemOf(options.prompt, SUMMARIZE_PROMPT, {
    target_tokens: String(target),
    update_rule: previous ? spaced(options.updateRule ?? SUMMARIZE_UPDATE_RULE) : "",
    keep_rule: options.keep ? ` Make sure to keep: ${options.keep}.` : "",
  });
  if (isAiCallError(system)) {
    return system;
  }
  const who = callerOf([input], options.caller);
  const answered = await structured(address, `${previousBlock}<conversation>\n${read}\n</conversation>`, SummaryShape, {
    system,
    // The cap follows the most the summary may be, not the aim: a provider that counts more tokens than the local
    // count still ends its reply, and a long reply is then shortened by the size check.
    defaults: { maxOutputTokens: outputTokensFor(Math.max(target, options.budget?.max ?? 0)) },
    shownRequired: ["keep_messages"],
    unescape: ["summary"],
    client: options.client,
    check: (found, final) => {
      const text = found.summary.trim();
      if (!text) {
        return "the summary is empty";
      }
      const unknown = found.keep_messages.filter((entry) => idOf(entry, userIds) === null);
      if (unknown.length > 0 && !final) {
        return `keep_messages names ${unknown.join(", ")}, which are not ids of user messages of the conversation: write only the ids, as in the square brackets, for example ["b1"]`;
      }
      return oversizeProblem(text, target, final);
    },
    caller: who,
    stop: options.stop,
    settings: options.settings,
  });
  if (isAiCallError(answered)) {
    return answered;
  }
  const text = answered.value.summary.trim();
  const shownText = measured(text, target);
  const named = new Set<string>();
  const dropped: string[] = [];
  for (const entry of answered.value.keep_messages) {
    const id = idOf(entry, userIds);
    if (id === null) {
      dropped.push(entry.length > 80 ? `${entry.slice(0, 80)}...` : entry);
    } else {
      named.add(id);
    }
  }
  let room = Math.max(0, total - shownText.tokens - latestTokens);
  const kept = new Set<string>();
  const skipped: string[] = [];
  let keptTokens = latestTokens;
  for (const message of userMessages) {
    const id = message.id as string;
    if (message === latest) {
      kept.add(id);
    } else if (named.has(id)) {
      const tokens = promptTokens(aiMessageModelText(message));
      if (tokens <= room) {
        kept.add(id);
        room -= tokens;
        keptTokens += tokens;
      } else {
        skipped.push(id);
      }
    }
  }
  return AiSummarySchema.parse({
    text,
    covers: covered.map((message) => message.id).filter((id): id is string => id !== null),
    leftOut: answered.value.left_out.trim(),
    targetTokens: target,
    ...shownText,
    keepMessages: userMessages.map((message) => message.id as string).filter((id) => kept.has(id)),
    skippedMessages: skipped,
    droppedKeepIds: dropped,
    keptTokens,
    usage: answered.usage,
    address: answered.address,
    caller: who,
  });
}

function spaced(rule: string): string {
  return /^\s/.test(rule) ? rule : ` ${rule}`;
}
