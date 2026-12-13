/**
 * `AiTurn`: what one model call returned. The result side of `generate`.
 *
 * `Settings.ts` is what the provider was told, `converters/Chat.ts` builds what it was sent, and this is what came back: the
 * assistant message, why the model stopped, and the token counts it reported. Nothing here is an input to a call; a
 * turn's message is appended to the next request's messages by whoever runs the loop.
 */

import { z } from "zod";

import { AiCallerSchema } from "../Caller";
import { AiCallErrorSchema } from "../Errors";
import type { AiCallError, AiCallErrorKind } from "../Errors";
import { AiMessageSchema, AiRole, aiMessageToolUses } from "../Messages";
import type { AiMessage } from "../Messages";

/**
 * Why the model stopped. The loop branches on this, so the distinctions are the point: `content_filter` is the
 * provider failing us, `refusal` is the model answering, and `max_tokens` (the output cap) is not `context_window` (the
 * conversation and the answer filled the model's window): a larger cap helps the first and never the second.
 */
export const AiStopReason = {
  EndTurn: "end_turn",
  ToolUse: "tool_use",
  MaxTokens: "max_tokens",
  ContextWindow: "context_window",
  StopSequence: "stop_sequence",
  ContentFilter: "content_filter",
  Refusal: "refusal",
} as const;
export type AiStopReason = (typeof AiStopReason)[keyof typeof AiStopReason];
export const AiStopReasonSchema = z.enum(AiStopReason);

/**
 * Something a call billed that is not a token: an image it made, seconds of audio. `partIndex` names the content part
 * of the call's message it paid for, when it paid for one.
 */
export const AiUsageUnitSchema = z
  .strictObject({
    // `image`, `audio_seconds` ...: the price list's kind
    kind: z.string().min(1),
    quantity: z.number().min(0),
    // `image`, `second` ...
    unit: z.string().min(1),
    // What sets the price within the kind: `1024x1024`, `hd`
    detail: z.string().nullable().default(null),
    partIndex: z.number().int().min(0).nullable().default(null),
  })
  .readonly();
export type AiUsageUnit = z.infer<typeof AiUsageUnitSchema>;

/**
 * The four token counts a call reported, normalised, and what else it billed (`units`). Authoritative: never derived
 * from deltas. The token counts add up across a turn (`AiTurnSpend`); `units` are the call's own, priced per message.
 */
export const AiUsageSchema = z
  .strictObject({
    inputTokens: z.number().int().min(0),
    outputTokens: z.number().int().min(0),
    cacheReadTokens: z.number().int().min(0).default(0),
    cacheWriteTokens: z.number().int().min(0).default(0),
    // Of `cacheWriteTokens`, those written with the 1-hour lifetime (Converse `cacheDetails`); unset when the call reported none.
    cacheWrite1hTokens: z.number().int().min(0).optional(),
    units: z.array(AiUsageUnitSchema).readonly().default(() => []),
    // Of `outputTokens`, the thinking tokens, when the provider splits them out.
    reasoningTokens: z.number().int().min(0).optional(),
    // What the provider charged for the call, when it says (OpenRouter's `usage.cost`); not our price list's figure.
    cost: z.number().min(0).optional(),
  })
  .readonly();
export type AiUsage = z.infer<typeof AiUsageSchema>;

/**
 * The share of a call's input that came from the provider's cache: `cacheRead / (input + cacheRead + cacheWrite)`, 0 when
 * the call had no input. The convention: `inputTokens` is the UNCACHED input, so the three counts are disjoint and add up
 * to the whole prompt (Bedrock Converse reports `inputTokens`, `cacheReadInputTokens` and `cacheWriteInputTokens` apart;
 * Ollama's `prompt_eval_count` counts the tokens it evaluated, `prompt_eval_cached_count` the ones it reused). The app,
 * the API and the tests all use this one formula (`docs/specs/CACHE_IMPROVEMENT_PLAN.md`).
 */
export function cacheHitRate(usage: Pick<AiUsage, "inputTokens" | "cacheReadTokens" | "cacheWriteTokens">): number {
  const total = usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
  return total === 0 ? 0 : usage.cacheReadTokens / total;
}

export const AiTurnSchema = z
  .strictObject({
    message: AiMessageSchema,
    stopReason: AiStopReasonSchema,
    usage: AiUsageSchema,
    // Whom the call answered: `usage` is theirs. Set by the client, never by a binding.
    caller: AiCallerSchema.nullable().default(null),
    // The provider's own stop reason, as it spelled it (`end_turn`, `STOP`, `model_context_window_exceeded`); `stopReason` is ours.
    providerStopReason: z.string().min(1).optional(),
    // Token log probabilities as the chat shape carries them, when they were asked for.
    logprobs: z.unknown().optional(),
    // The parameters the converter left out of the request because the model has no such parameter: the run record's account of what was not sent.
    dropped: z.array(z.strictObject({ field: z.string().min(1), reason: z.string() })).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.message.role !== AiRole.ASSISTANT) {
      ctx.addIssue({ code: "custom", message: "a generation's message is always from the assistant" });
    }
    if (value.stopReason === AiStopReason.ToolUse && aiMessageToolUses(value.message).length === 0) {
      ctx.addIssue({ code: "custom", message: "stop_reason tool_use with no tool_use content" });
    }
  })
  .readonly();
export type AiTurn = z.infer<typeof AiTurnSchema>;

/** What a call ends with: the generation, or the error that says why there is none. */
export type AiCallResult = AiTurn | AiCallError;

/** Whether `value` is the error side of a call's result (`isinstance(value, AiCallError)`). */
export function isAiCallError(value: unknown): value is AiCallError {
  return (
    typeof value === "object" &&
    value !== null &&
    "code" in value &&
    "retryable" in value &&
    "kind" in value &&
    !("stopReason" in value)
  );
}

/** Whether `value` is a generation (`isinstance(value, AiTurn)`). */
export function isAiTurn(value: unknown): value is AiTurn {
  return typeof value === "object" && value !== null && "stopReason" in value && "usage" in value && "message" in value;
}

/** An `AiCallError` from its parts: `partial` is `null` unless given. */
export function aiCallError(fields: {
  readonly kind: AiCallErrorKind;
  readonly code: string;
  readonly message: string;
  readonly retryable: boolean;
  readonly partial?: AiMessage | null;
  readonly status?: number;
  readonly errorType?: string;
}): AiCallError {
  return AiCallErrorSchema.parse({ ...fields, partial: fields.partial ?? null });
}
