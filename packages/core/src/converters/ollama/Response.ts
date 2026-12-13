/**
 * An Ollama `/api/chat` answer to a `ChatResult`. The wire facts it encodes: usage is in the final frame only;
 * `done_reason` is `stop` even when the model called a tool, so a tool call is known by `tool_calls`; tool calls arrive
 * whole; thinking is a string with no signature.
 */

import { AiErrorCode } from "../../ErrorCodes";
import { ChatErrorType, ChatFinishReason, ReasoningDetailType, chatError, fail, ok } from "../Converter";
import type { ChatError, ChatResult, ResponseContext, Result } from "../Converter";
import { normaliseUsage } from "../Usage";
import type { ChatUsage } from "../Usage";
import { OLLAMA_REASONING_FORMAT, ollamaRecord } from "./OllamaWire";
import type { OllamaWire } from "./OllamaWire";

const DONE_REASON_LENGTH = "length";
const TOOL_TYPE = "function";
const CHAT_OBJECT = "chat.completion";

/**
 * `length` is truncation; a tool call is known by its presence, never by the reason. Ollama reports no stop of its own for a
 * full context window, so a context-window stop is never guessed here.
 */
export function ollamaFinishReason(doneReason: unknown, calledTools: boolean): ChatFinishReason {
  if (doneReason === DONE_REASON_LENGTH) {
    return ChatFinishReason.Length;
  }
  return calledTools ? ChatFinishReason.ToolCalls : ChatFinishReason.Stop;
}

/**
 * The usage of a final frame. Ollama counts what it evaluated: `prompt_eval_count` leaves out the part of the prompt it
 * served from its cache (`prompt_eval_cached_count`), and a full hit may leave it out altogether. `null` when the frame
 * carries no count at all: usage is never guessed.
 */
export function ollamaUsage(frame: OllamaWire, options: { readonly embedding?: boolean } = {}): ChatUsage | null {
  const counted = options.embedding === true ? "prompt_eval_count" in frame : "eval_count" in frame;
  if (!counted) {
    return null;
  }
  return normaliseUsage({
    inputTokens: Number(frame["prompt_eval_count"] || 0),
    outputTokens: options.embedding === true ? 0 : Number(frame["eval_count"]),
    cacheReadTokens: Number(frame["prompt_eval_cached_count"] || 0),
    inputExcludesCache: true,
    reasoningInCompletion: true,
  });
}

export function ollamaMissingUsage(): ChatError {
  return chatError({
    status: 502,
    message: "Ollama's final frame carried no token counts; usage is never guessed",
    error_type: ChatErrorType.Server,
    provider_code: AiErrorCode.MissingUsage,
    retryable: true,
  });
}

export function ollamaMalformedToolCall(message: string): ChatError {
  return chatError({ status: 502, message, error_type: ChatErrorType.Server, provider_code: AiErrorCode.MalformedToolInput, retryable: true });
}

export type OllamaToolCall = { id: string; type: string; function: { name: string; arguments: string } };

/** One Ollama tool call as the chat shape's; `ids` supplies the id Ollama did not give. */
export function ollamaToolCall(call: OllamaWire, mint: () => string): Result<OllamaToolCall, ChatError> {
  const fn = ollamaRecord(call["function"]);
  let args: unknown = fn["arguments"] || {};
  if (typeof args === "string") {
    try {
      args = JSON.parse(args);
    } catch (error) {
      return fail(ollamaMalformedToolCall(`tool call arguments are not JSON: ${error instanceof Error ? error.message : String(error)}`));
    }
  }
  if (typeof args !== "object" || args === null || Array.isArray(args) || !fn["name"]) {
    return fail(ollamaMalformedToolCall("a tool call without a name or an object of arguments"));
  }
  return ok({ id: String(call["id"] || mint()), type: TOOL_TYPE, function: { name: String(fn["name"]), arguments: JSON.stringify(args) } });
}

/** The reasoning an Ollama message carries, as a `reasoning` string and its detail. */
export function ollamaReasoning(thinking: string, index: number): { reasoning: string; reasoning_details: Record<string, unknown>[] } {
  return {
    reasoning: thinking,
    reasoning_details: [{ type: ReasoningDetailType.Text, text: thinking, index, format: OLLAMA_REASONING_FORMAT }],
  };
}

export function fromOllamaChatResponse(res: OllamaWire, ctx: ResponseContext): Result<ChatResult, ChatError> {
  const message = ollamaRecord(res["message"]);
  const calls: OllamaToolCall[] = [];
  for (const call of Array.isArray(message["tool_calls"]) ? (message["tool_calls"] as OllamaWire[]) : []) {
    const converted = ollamaToolCall(call, () => ctx.ids.next("call"));
    if (!converted.ok) {
      return converted;
    }
    calls.push(converted.value);
  }
  const usage = ollamaUsage(res);
  if (usage === null) {
    return fail(ollamaMissingUsage());
  }
  const text = typeof message["content"] === "string" ? message["content"] : "";
  const out: Record<string, unknown> = { role: "assistant", content: text === "" && calls.length > 0 ? null : text };
  const thinking = message["thinking"];
  if (typeof thinking === "string" && thinking !== "") {
    Object.assign(out, ollamaReasoning(thinking, 0));
  }
  if (calls.length > 0) {
    out["tool_calls"] = calls;
  }
  return ok({
    id: ctx.id,
    object: CHAT_OBJECT,
    created: ctx.created,
    model: ctx.model.id,
    system_fingerprint: null,
    choices: [{ index: 0, finish_reason: ollamaFinishReason(res["done_reason"], calls.length > 0), message: out }],
    usage,
  } as ChatResult);
}
