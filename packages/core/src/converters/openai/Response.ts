/**
 * An OpenAI chat completion to a `ChatResult`: the same shape with the gaps filled (compatible servers leave `id`,
 * `created`, `system_fingerprint` or `usage` out), `function_call` read as `tool_calls`, a server's own reasoning field
 * (`reasoning_content` or `reasoning`) kept as `reasoning`, and the usage recomputed in one place.
 */

import { ChatErrorType, ChatFinishReason, ReasoningDetailType, chatError, fail, ok } from "../Converter";
import type { ChatError, ChatResult, ResponseContext, Result } from "../Converter";
import { normaliseUsage } from "../Usage";
import type { ChatUsage } from "../Usage";
import { OpenAiFlavour, openAiRecord } from "./OpenAiWire";
import type { OpenAiWire } from "./OpenAiWire";

const CHAT_OBJECT = "chat.completion";
const FINISH_FUNCTION_CALL = "function_call";
/** The `format` a reasoning detail carries when an OpenAI-shaped server wrote the text. */
export const OPENAI_REASONING_FORMAT = "openai-chat-v1";

const FINISH_REASONS: ReadonlySet<string> = new Set(Object.values(ChatFinishReason));

export function openAiFinishReason(finish: unknown): ChatFinishReason {
  if (finish === FINISH_FUNCTION_CALL) {
    return ChatFinishReason.ToolCalls;
  }
  return typeof finish === "string" && FINISH_REASONS.has(finish) ? (finish as ChatFinishReason) : ChatFinishReason.Stop;
}

/** OpenAI's usage as the chat shape's: its `prompt_tokens` already holds the cache reads, and `completion_tokens` the reasoning. */
export function openAiUsage(usage: unknown): ChatUsage | undefined {
  const raw = openAiRecord(usage);
  if (typeof raw["prompt_tokens"] !== "number" || typeof raw["completion_tokens"] !== "number") {
    return undefined;
  }
  const cached = openAiRecord(raw["prompt_tokens_details"])["cached_tokens"];
  const reasoning = openAiRecord(raw["completion_tokens_details"])["reasoning_tokens"];
  const cost = raw["cost"];
  return normaliseUsage({
    inputTokens: raw["prompt_tokens"],
    outputTokens: raw["completion_tokens"],
    ...(typeof cached === "number" ? { cacheReadTokens: cached } : {}),
    ...(typeof reasoning === "number" ? { reasoningTokens: reasoning } : {}),
    ...(typeof cost === "number" ? { cost } : {}),
    inputExcludesCache: false,
    reasoningInCompletion: true,
  });
}

/** The reasoning text a server put on a message or delta, under whichever name it uses. */
export function openAiReasoningText(holder: OpenAiWire): string | undefined {
  for (const key of ["reasoning", "reasoning_content"]) {
    if (typeof holder[key] === "string" && holder[key] !== "") {
      return holder[key];
    }
  }
  return undefined;
}

export function openAiReasoningFields(text: string): { reasoning: string; reasoning_details: OpenAiWire[] } {
  return { reasoning: text, reasoning_details: [{ type: ReasoningDetailType.Text, text, index: 0, format: OPENAI_REASONING_FORMAT }] };
}

function messageOf(raw: OpenAiWire, flavour: OpenAiFlavour): OpenAiWire {
  const message: OpenAiWire = { role: "assistant", content: raw["content"] ?? null };
  if (typeof raw["refusal"] === "string" && raw["refusal"] !== "") {
    message["refusal"] = raw["refusal"];
  }
  if (Array.isArray(raw["annotations"])) {
    message["annotations"] = raw["annotations"];
  }
  if (flavour === OpenAiFlavour.OpenRouter) {
    for (const key of ["reasoning", "reasoning_details"]) {
      if (raw[key] !== undefined) {
        message[key] = raw[key];
      }
    }
  } else {
    const text = openAiReasoningText(raw);
    if (text !== undefined) {
      Object.assign(message, openAiReasoningFields(text));
    }
  }
  const calls = Array.isArray(raw["tool_calls"]) ? raw["tool_calls"] : raw["function_call"] === undefined ? [] : [{ id: "", type: "function", function: raw["function_call"] }];
  if (calls.length > 0) {
    message["tool_calls"] = (calls as OpenAiWire[]).map((call) => ({ id: call["id"], type: call["type"] ?? "function", function: call["function"] }));
  }
  return message;
}

export function fromOpenAiResponse(res: OpenAiWire, ctx: ResponseContext, flavour: OpenAiFlavour): Result<ChatResult, ChatError> {
  const choices = Array.isArray(res["choices"]) ? (res["choices"] as OpenAiWire[]) : [];
  if (choices.length === 0) {
    return fail(chatError({ status: 502, message: "the answer has no choice", error_type: ChatErrorType.Server, retryable: true }));
  }
  const usage = openAiUsage(res["usage"]);
  return ok({
    id: typeof res["id"] === "string" ? res["id"] : ctx.id,
    object: CHAT_OBJECT,
    created: typeof res["created"] === "number" ? res["created"] : ctx.created,
    model: typeof res["model"] === "string" ? res["model"] : ctx.model.id,
    system_fingerprint: typeof res["system_fingerprint"] === "string" ? res["system_fingerprint"] : null,
    ...(typeof res["service_tier"] === "string" ? { service_tier: res["service_tier"] } : {}),
    choices: choices.map((choice, position) => {
      const message = messageOf(openAiRecord(choice["message"]), flavour);
      const hasCalls = Array.isArray(message["tool_calls"]);
      const finish = openAiFinishReason(choice["finish_reason"]);
      return {
        index: typeof choice["index"] === "number" ? choice["index"] : position,
        finish_reason: finish === ChatFinishReason.Stop && hasCalls ? ChatFinishReason.ToolCalls : finish,
        message,
        ...(choice["logprobs"] === undefined || choice["logprobs"] === null ? {} : { logprobs: choice["logprobs"] }),
      };
    }),
    ...(usage === undefined ? {} : { usage }),
  } as ChatResult);
}
