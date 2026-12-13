// A Messages API answer -> ChatResult. Pure.
import type { ChatResult } from "@agent-harness/openrouter";

import { REASONING_FORMATS } from "../Chat";
import { ChatFinishReason, fail, ok } from "../Converter";
import type { ChatError, ResponseContext, Result } from "../Converter";
import { normaliseUsage } from "../Usage";
import { asRecord } from "../WireHelpers";
import { anthropicError } from "./Errors";

/** The origin tag on `reasoning_details` written from Claude's thinking blocks. Bedrock and the 1P API share it: signatures are portable. */
export const ANTHROPIC_REASONING_FORMAT = REASONING_FORMATS["anthropic"] as string;

export type AnthropicUsage = {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number } | null;
  output_tokens_details?: { thinking_tokens?: number } | null;
};

export type AnthropicContentBlock =
  | { type: "text"; text: string }
  | { type: "thinking"; thinking: string; signature?: string }
  | { type: "redacted_thinking"; data: string }
  | { type: "tool_use"; id: string; name: string; input?: unknown }
  | { type: string; [key: string]: unknown };

export type AnthropicMessage = {
  id: string;
  type: "message";
  role: "assistant";
  model: string;
  content: AnthropicContentBlock[];
  stop_reason: string | null;
  stop_sequence?: string | null;
  stop_details?: { explanation?: string | null } | null;
  usage: AnthropicUsage;
};

/** What the transport hands a converter when the provider answers: a message, or the error body that stands in for one. */
export type AnthropicResponse = AnthropicMessage | { type: "error"; error: { type: string; message: string }; request_id?: string };

/** Anthropic `stop_reason` -> `finish_reason`. */
export const ANTHROPIC_FINISH: Readonly<Record<string, ChatFinishReason>> = {
  end_turn: ChatFinishReason.Stop,
  stop_sequence: ChatFinishReason.Stop,
  pause_turn: ChatFinishReason.Stop,
  compaction: ChatFinishReason.Stop,
  tool_use: ChatFinishReason.ToolCalls,
  max_tokens: ChatFinishReason.Length,
  model_context_window_exceeded: ChatFinishReason.Length,
  refusal: ChatFinishReason.ContentFilter,
};

export function finishOf(stopReason: string | null | undefined): ChatFinishReason {
  return stopReason === null || stopReason === undefined ? ChatFinishReason.Stop : (ANTHROPIC_FINISH[stopReason] ?? ChatFinishReason.Error);
}

/**
 * Anthropic's `input_tokens` leaves out what was read from or written to the cache (both are added back) and its
 * `output_tokens` already holds the thinking tokens, which are named in the details. The arithmetic is `normaliseUsage`'s.
 */
export function anthropicUsage(usage: AnthropicUsage): NonNullable<ChatResult["usage"]> {
  return normaliseUsage({
    inputTokens: usage.input_tokens ?? 0,
    outputTokens: usage.output_tokens ?? 0,
    ...(usage.cache_read_input_tokens == null ? {} : { cacheReadTokens: usage.cache_read_input_tokens }),
    ...(usage.cache_creation_input_tokens == null ? {} : { cacheWriteTokens: usage.cache_creation_input_tokens }),
    ...(usage.output_tokens_details?.thinking_tokens === undefined ? {} : { reasoningTokens: usage.output_tokens_details.thinking_tokens }),
    inputExcludesCache: true,
    reasoningInCompletion: true,
  });
}

type Message = ChatResult["choices"][number]["message"];
type Detail = NonNullable<Message["reasoning_details"]>[number];

export function fromAnthropicResponse(res: AnthropicResponse, ctx: ResponseContext): Result<ChatResult, ChatError> {
  if (res.type === "error") {
    return fail(anthropicError({ body: res }));
  }
  const text: string[] = [];
  const reasoning: string[] = [];
  const details: Detail[] = [];
  const toolCalls: NonNullable<Message["tool_calls"]> = [];
  res.content.forEach((block, index) => {
    if (block.type === "text" && typeof block["text"] === "string") {
      text.push(block["text"]);
    } else if (block.type === "thinking") {
      const thinking = typeof block["thinking"] === "string" ? block["thinking"] : "";
      const signature = typeof block["signature"] === "string" ? block["signature"] : undefined;
      reasoning.push(thinking);
      details.push({ type: "reasoning.text", text: thinking, ...(signature === undefined ? {} : { signature }), format: ANTHROPIC_REASONING_FORMAT, index });
    } else if (block.type === "redacted_thinking" && typeof block["data"] === "string") {
      details.push({ type: "reasoning.encrypted", data: block["data"], format: ANTHROPIC_REASONING_FORMAT, index });
    } else if (block.type === "tool_use" && typeof block["id"] === "string" && typeof block["name"] === "string") {
      toolCalls.push({ id: block["id"], type: "function", function: { name: block["name"], arguments: JSON.stringify(asRecord(block["input"]) ?? block["input"] ?? {}) } });
    }
    // Server tool blocks and citations have no slot in a chat message; they stay in the provider record.
  });
  const finish = finishOf(res.stop_reason);
  const content = text.join("");
  const refused = res.stop_reason === "refusal";
  const message: Message = {
    role: "assistant",
    content: content === "" && toolCalls.length > 0 ? null : content,
    ...(reasoning.length > 0 ? { reasoning: reasoning.join("") } : {}),
    ...(details.length > 0 ? { reasoning_details: details } : {}),
    ...(refused ? { refusal: res.stop_details?.explanation ?? content } : {}),
    ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
  };
  return ok({
    id: ctx.id,
    object: "chat.completion",
    created: ctx.created,
    model: res.model === "" ? ctx.model.id : res.model,
    choices: [{ index: 0, finish_reason: finish, message }],
    system_fingerprint: null,
    usage: anthropicUsage(res.usage),
  });
}
