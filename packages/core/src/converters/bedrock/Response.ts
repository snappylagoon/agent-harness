// A Converse answer -> ChatResult. Pure.
import type { ChatResult } from "@agent-harness/openrouter";

import { AiCacheTtl } from "../../Messages";
import { adapterFor } from "../../reasoning/Registry";
import { REASONING_FORMATS } from "../Chat";
import { ChatErrorType, ChatFinishReason, chatError, fail, ok } from "../Converter";
import type { ChatError, ResponseContext, Result } from "../Converter";
import { normaliseUsage } from "../Usage";
import { asRecord } from "../WireHelpers";
import { base64Text } from "./Wire";
import type { Wire } from "./Wire";

/** Converse `stopReason` -> `finish_reason`. A reason of the model failing (`malformed_*`) is an error, not a finish. */
export const BEDROCK_FINISH: Readonly<Record<string, ChatFinishReason>> = {
  end_turn: ChatFinishReason.Stop,
  stop_sequence: ChatFinishReason.Stop,
  tool_use: ChatFinishReason.ToolCalls,
  max_tokens: ChatFinishReason.Length,
  model_context_window_exceeded: ChatFinishReason.Length,
  guardrail_intervened: ChatFinishReason.ContentFilter,
  content_filtered: ChatFinishReason.ContentFilter,
};

export const MALFORMED_STOP_REASONS: ReadonlySet<string> = new Set(["malformed_tool_use", "malformed_model_output"]);

/** An unmapped value ends the turn: Converse reports no refusal of its own, so none is guessed. */
export function bedrockFinish(stopReason: string | null | undefined): ChatFinishReason {
  return BEDROCK_FINISH[stopReason ?? ""] ?? ChatFinishReason.Stop;
}

/** A turn Converse stopped on malformed output: a fresh sample may parse, so another attempt can help. */
export function malformedError(stopReason: string): ChatError {
  return chatError({ status: 502, message: `Converse stopped the turn on ${stopReason}`, error_type: ChatErrorType.ProviderUnavailable, provider_code: stopReason, retryable: true });
}

/** `inputTokens` leaves out what was read from or written to the cache (both are added back) and `outputTokens` holds the reasoning. */
export function bedrockUsage(raw: Wire | null | undefined): NonNullable<ChatResult["usage"]> | null {
  if (raw === null || raw === undefined || !("inputTokens" in raw) || !("outputTokens" in raw)) {
    return null;
  }
  return normaliseUsage({
    inputTokens: Number(raw["inputTokens"]),
    outputTokens: Number(raw["outputTokens"]),
    cacheReadTokens: Number(raw["cacheReadInputTokens"] ?? 0),
    cacheWriteTokens: Number(raw["cacheWriteInputTokens"] ?? 0),
    inputExcludesCache: true,
    reasoningInCompletion: true,
  });
}

type Message = ChatResult["choices"][number]["message"];
type Detail = NonNullable<Message["reasoning_details"]>[number];

/** The `format` a reasoning detail carries for the family of this model (Claude signs, so the origin must travel). */
export function reasoningFormat(modelId: string): string | undefined {
  return REASONING_FORMATS[adapterFor({ modelId }).family];
}

export function fromBedrockResponse(res: Wire, ctx: ResponseContext): Result<ChatResult, ChatError> {
  const stop = res["stopReason"] as string | undefined;
  if (stop !== undefined && MALFORMED_STOP_REASONS.has(stop)) {
    return fail(malformedError(stop));
  }
  const usage = bedrockUsage(asRecord(res["usage"]));
  if (usage === null) {
    return fail(chatError({ status: 502, message: "Converse returned no token counts; usage is never guessed", error_type: ChatErrorType.ProviderUnavailable, retryable: true }));
  }
  const format = reasoningFormat(ctx.model.id);
  const tag = format === undefined ? {} : { format };
  const blocks = (asRecord(asRecord(res["output"])?.["message"])?.["content"] as Wire[] | undefined) ?? [];
  const text: string[] = [];
  const reasoning: string[] = [];
  const details: Detail[] = [];
  const calls: NonNullable<Message["tool_calls"]> = [];
  blocks.forEach((block, index) => {
    if ("text" in block) {
      text.push(String(block["text"]));
    } else if ("toolUse" in block) {
      const use = asRecord(block["toolUse"]) ?? {};
      calls.push({ id: String(use["toolUseId"]), type: "function", function: { name: String(use["name"]), arguments: JSON.stringify(use["input"] ?? {}) } });
    } else if ("reasoningContent" in block) {
      const content = asRecord(block["reasoningContent"]) ?? {};
      if ("redactedContent" in content) {
        details.push({ type: "reasoning.encrypted", data: base64Text(content["redactedContent"] as Uint8Array), index, ...tag });
      } else if (content["reasoningText"] !== undefined) {
        const piece = asRecord(content["reasoningText"]) ?? {};
        const words = String(piece["text"] ?? "");
        const signature = piece["signature"];
        reasoning.push(words);
        details.push({ type: "reasoning.text", text: words, ...(typeof signature === "string" ? { signature } : {}), index, ...tag });
      }
    }
  });
  const content = text.join("");
  const message: Message = {
    role: "assistant",
    content: content === "" && calls.length > 0 ? null : content,
    ...(reasoning.length > 0 ? { reasoning: reasoning.join("") } : {}),
    ...(details.length > 0 ? { reasoning_details: details } : {}),
    ...(calls.length > 0 ? { tool_calls: calls } : {}),
  };
  return ok({
    id: ctx.id,
    object: "chat.completion",
    created: ctx.created,
    model: ctx.model.id,
    choices: [{ index: 0, finish_reason: bedrockFinish(stop), message }],
    system_fingerprint: null,
    usage,
  });
}

/**
 * Of the tokens a call wrote to the cache, those written with the 1-hour lifetime: `TokenUsage.cacheDetails` is a list of
 * `{inputTokens, ttl: "5m" | "1h"}` (https://docs.aws.amazon.com/bedrock/latest/APIReference/API_runtime_CacheDetail.html).
 * `null` when the answer carries no details (a model without 1-hour caching), so nothing is claimed. The chat usage has no
 * slot for it, so a binding reads it off the raw usage and sets it on the `AiUsage`.
 */
export function bedrockCacheWrite1hTokens(rawUsage: Wire | null | undefined): number | null {
  const details = rawUsage?.["cacheDetails"];
  if (!Array.isArray(details)) {
    return null;
  }
  let total = 0;
  for (const detail of details) {
    const entry = asRecord(detail) ?? {};
    if (entry["ttl"] === AiCacheTtl.OneHour) {
      total += Number(entry["inputTokens"] ?? 0) || 0;
    }
  }
  return total;
}
