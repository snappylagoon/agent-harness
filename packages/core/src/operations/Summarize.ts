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
import { roughTextTokens } from "../Tokens";
import type { AiOperationInput } from "./Inputs";
import { SUMMARIZE_PROMPT, SUMMARIZE_UPDATE_RULE, systemOf } from "./Prompts";
import { AiSummarySchema } from "./Results";
import type { AiSummary } from "./Results";
import { callerOf, readingOf, refused } from "./Support";
import { AiErrorCode } from "../ErrorCodes";

/** `summarize`: a conversation in fewer tokens, naming the messages it stands in for. */

// The model's own key for what it dropped is `left_out`: the prompt names it so.
const SummaryShape = z.object({
  summary: z.string(),
  left_out: z.string().default(""),
  // The ids of earlier user messages to keep word for word (`keepMessages`).
  keep_messages: z.array(z.string()).default(() => []),
});

/** The least the summary text is told to aim at, however large the latest user message that is kept beside it. */
const MIN_TEXT_TARGET = 100;

export type SummarizeOptions = AiOperationOptions &
  BudgetOptions & {
    /** The last this many messages are left out of the summary (the caller keeps them as they are). */
    readonly keepRecent?: number;
    /** The summary so far: the new one carries it forward (`<previous_summary>`, with the update rule added). */
    readonly previousSummary?: string | null;
    /** What must survive. */
    readonly keep?: string | null;
    /**
     * The update rule added to the prompt when there is a previous summary (the `op_summarize_update` prompt's text); null:
     * the built-in `SUMMARIZE_UPDATE_RULE`.
     */
    readonly updateRule?: string | null;
    /**
     * The user messages the previous summary kept word for word, with their ids: offered to the model again beside the
     * span's own user messages (older first), so it may keep or drop each, under the same budget. They are not part of what
     * the summary `covers` (an earlier summary already does), and the latest-message rule is about the span only.
     */
    readonly carried?: readonly AiMessage[];
  };

/**
 * A checkpoint of `input` (text, messages or a context) of about a budget of tokens: `targetTokens`, or the share of the
 * input given by `budget` (default `COMPACTION_BUDGET`). `covers` names the messages it stands in for. The messages are
 * not touched: the caller decides what to do with the summary.
 *
 * A summary over 1.5 times its target is sent back once to be tightened; if it is still over it is kept whole and the
 * result says `overBudget`. One the model could not finish (the output limit) is an error, never a result.
 *
 * The model also names, in `keep_messages`, the earlier user messages most relevant to the task (ids, as the bare id, `[id]` or
 * the transcript line: `idOf`; unknown ids and ids of other roles are asked about once, then dropped and listed in
 * `droppedKeepIds`, never a failure of the summary). The result's `keepMessages` are those that fit, with the latest user message of the span
 * which is always kept: whole messages, in conversation order, for the caller to copy word for word after the summary.
 * The budget covers the text and the kept messages: the model is told the share for the text (the budget less the latest
 * user message), and a named message that does not fit in what is left is skipped and listed in `skippedMessages`.
 *
 * The model's JSON key for what was dropped is `left_out` (the prompt says so); it is read as such.
 */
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
  const latestTokens = latest === null ? 0 : roughTextTokens(aiMessageModelText(latest));
  // what the summary text aims at: the budget less the message that is always kept beside it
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
    // room for the most a summary may be and the JSON around it, unless the caller set a cap
    defaults: { maxOutputTokens: outputTokensFor(target) },
    shownRequired: ["keep_messages"],
    unescape: ["summary"],
    client: options.client,
    check: (found, final) => {
      const text = found.summary.trim();
      if (!text) {
        return "the summary is empty";
      }
      // spelled as the transcript line or not, an entry is an id of a user message of the span, or it is asked about once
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
      // still not an id of a user message after the one correction: the list is an extra, the summary stands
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
      const tokens = roughTextTokens(aiMessageModelText(message));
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

/** `rule` with the one leading space the prompt's `$update_rule` slot expects (a file's body arrives trimmed). */
function spaced(rule: string): string {
  return /^\s/.test(rule) ? rule : ` ${rule}`;
}
