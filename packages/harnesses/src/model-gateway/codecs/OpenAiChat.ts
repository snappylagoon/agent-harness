import { type AiCallError, assertNever, AiStopReason, isAiCallError, type AiTurn, AiRole, type AiStreamEvent } from "@agent-harness/core";
import { isAiTurn } from "@agent-harness/core/generation/Result";
import type { AiUsage } from "@agent-harness/core/generation/Result";
import type { AiContent } from "@agent-harness/core/Messages";
import type { AiTool } from "@agent-harness/core/ToolDefinition";
import { Conversation, GatewayRequestError, argumentsOf, isRecord, promptTokens, sseData, str } from "../Codec";
import type { EncodeOptions, GatewayFailure, GatewayRequest, IGatewayCodec } from "../Codec";
import { imagePart, limitOf, openAiFailure, openAiRequestError, openAiStatus, samplingKnobs, textOf, toolChoiceOf, toolOf } from "./OpenAiCommon";

/**
 * OpenAI's Chat Completions API as Agent Harness types (`POST /v1/chat/completions`): what an OpenAI-compatible client
 * sends, decoded to the canonical request, and a model's stream encoded as `chat.completion.chunk` events.
 *
 * Notes (sources in `docs/MODEL_GATEWAY.md`):
 *
 * - `system` and `developer` messages are the context's system text (one that is not first is user text where it stands);
 *   the `function` role (deprecated) is refused.
 * - An assistant message's `tool_calls` are `tool_use` parts, a `tool` message is a `tool_result`; parallel calls are
 *   several `tool_calls` and several `tool` messages, which become one assistant and one tool message.
 * - Streaming: a first chunk with `delta.role`, text as `delta.content`, a tool call as `delta.tool_calls[index]` (id and
 *   name on the first chunk of a call, its arguments as string fragments after), a last chunk with `finish_reason`, a usage
 *   chunk (empty `choices`) only when `stream_options.include_usage` was asked for, then `data: [DONE]`.
 * - Reasoning has no place in this format: a model's reasoning is not sent.
 * - Only function tools are taken; any other tool type is left out.
 */

const FINISH_REASONS: Readonly<Record<string, string>> = {
  [AiStopReason.EndTurn]: "stop",
  [AiStopReason.ToolUse]: "tool_calls",
  [AiStopReason.MaxTokens]: "length",
  [AiStopReason.StopSequence]: "stop",
  [AiStopReason.ContextWindow]: "length",
  [AiStopReason.ContentFilter]: "content_filter",
  [AiStopReason.Refusal]: "content_filter",
};

// ── request ────────────────────────────────────────────────────────────────────

/** A Chat Completions request as the canonical form. Throws `GatewayRequestError` for one that is not a request. */
export function decodeChatRequest(body: unknown): GatewayRequest {
  try {
    return decode(body);
  } catch (error) {
    const issues = (error as { issues?: readonly { message: string }[] }).issues;
    if (!(error instanceof GatewayRequestError) && issues !== undefined) {
      throw new GatewayRequestError(`not a conversation the model can be sent: ${issues[0]?.message ?? "invalid"}`);
    }
    throw error;
  }
}

function decode(body: unknown): GatewayRequest {
  if (!isRecord(body)) {
    throw new GatewayRequestError("the body is not a JSON object");
  }
  const raw = body.messages;
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new GatewayRequestError("`messages` must be a non-empty list");
  }
  const conversation = new Conversation();
  raw.forEach((message: unknown, at: number) => {
    if (!isRecord(message)) {
      throw new GatewayRequestError(`messages[${at}] is not an object`);
    }
    const where = `messages[${at}]`;
    switch (message.role) {
      case "system":
      case "developer":
        conversation.instruct(textOf(message.content));
        break;
      case "user":
        conversation.user(userParts(message.content, where));
        break;
      case "assistant":
        conversation.assistant([...assistantText(message.content), ...toolCalls(message.tool_calls, where)]);
        break;
      case "tool": {
        if (!message.tool_call_id) {
          throw new GatewayRequestError(`${where}: a tool message names no tool_call_id`);
        }
        conversation.toolResult(String(message.tool_call_id), textOf(message.content));
        break;
      }
      default:
        throw new GatewayRequestError(`${where}: unknown role ${JSON.stringify(str(message.role))}`);
    }
  });
  const first = conversation.messages[0];
  if (first === undefined) {
    throw new GatewayRequestError("no message carries anything to send");
  }
  if (first.role !== AiRole.USER) {
    throw new GatewayRequestError("the first message must be from the user");
  }
  const choice = toolChoiceOf(body.tool_choice);
  const tools = choice.none ? [] : [...toolsOf(body.tools)];
  const knobs = samplingKnobs(body);
  if (choice.choice !== null && tools.length > 0) {
    knobs.toolChoice = choice.choice;
  }
  const options = isRecord(body.stream_options) ? body.stream_options : {};
  return {
    model: str(body.model),
    system: conversation.system,
    messages: [...conversation.messages],
    tools,
    maxTokens: limitOf(body.max_completion_tokens ?? body.max_tokens, "max_completion_tokens"),
    stream: body.stream === true,
    knobs,
    cached: new Set(),
    includeUsage: options.include_usage === true,
  };
}

function userParts(content: unknown, where: string): AiContent[] {
  if (typeof content === "string") {
    return content ? [{ kind: "text", text: content }] : [];
  }
  if (!Array.isArray(content)) {
    throw new GatewayRequestError(`${where}.content must be a string or a list of parts`);
  }
  return content.filter(isRecord).flatMap((part): AiContent[] => {
    if (part.type === "text") {
      const text = str(part.text);
      return text ? [{ kind: "text", text }] : [];
    }
    if (part.type === "image_url") {
      const image = isRecord(part.image_url) ? part.image_url : {};
      return [imagePart(str(image.url) || str(part.image_url))];
    }
    return [{ kind: "text", text: `[${str(part.type) || "unknown"} content not supported by this model]` }];
  });
}

function assistantText(content: unknown): AiContent[] {
  const text = textOf(content);
  return text ? [{ kind: "text", text }] : [];
}

function toolCalls(calls: unknown, where: string): AiContent[] {
  if (calls === undefined || calls === null) {
    return [];
  }
  if (!Array.isArray(calls)) {
    throw new GatewayRequestError(`${where}.tool_calls must be a list`);
  }
  return calls.map((call, at): AiContent => {
    const label = `${where}.tool_calls[${at}]`;
    if (!isRecord(call) || !isRecord(call.function) || !call.id || !call.function.name) {
      throw new GatewayRequestError(`${label} needs an id and a function name`);
    }
    return {
      kind: "tool_use",
      toolUseId: String(call.id),
      name: String(call.function.name),
      input: argumentsOf(call.function.arguments, label),
    };
  });
}

function* toolsOf(tools: unknown): Generator<AiTool> {
  if (!Array.isArray(tools)) {
    return;
  }
  for (const tool of tools) {
    if (isRecord(tool) && tool.type === "function" && isRecord(tool.function) && tool.function.name) {
      yield toolOf(String(tool.function.name), tool.function.description, tool.function.parameters);
    }
  }
}

// ── response ───────────────────────────────────────────────────────────────────

function usageOf(usage: AiUsage | null | undefined): Record<string, unknown> {
  const input = usage === null || usage === undefined ? 0 : promptTokens(usage);
  const output = usage?.outputTokens ?? 0;
  return {
    prompt_tokens: input,
    completion_tokens: output,
    total_tokens: input + output,
    prompt_tokens_details: { cached_tokens: usage?.cacheReadTokens ?? 0 },
    completion_tokens_details: { reasoning_tokens: 0 },
  };
}

/** Our deltas as `chat.completion.chunk` events; the encoder holds only what the next chunk needs. */
export class ChatStreamEncoder {
  // our block index -> the tool call's index among the message's tool calls
  private readonly calls = new Map<number, number>();
  private stop: string | null = null;
  private usage: AiUsage | null = null;

  constructor(private readonly options: EncodeOptions) {}

  private created(): number {
    return this.options.created ?? Math.floor(Date.now() / 1000);
  }

  private chunk(delta: Record<string, unknown>, finish: string | null): Uint8Array {
    return sseData({
      id: this.options.messageId,
      object: "chat.completion.chunk",
      created: this.created(),
      model: this.options.model,
      choices: [{ index: 0, delta, logprobs: null, finish_reason: finish }],
    });
  }

  start(): Uint8Array[] {
    return [this.chunk({ role: "assistant", content: "" }, null)];
  }

  feed(event: AiStreamEvent): Uint8Array[] {
    if (isAiCallError(event) || isAiTurn(event)) {
      return [];
    }
    switch (event.kind) {
      case "text":
        return event.text ? [this.chunk({ content: event.text }, null)] : [];
      case "tool_use_start": {
        const index = this.calls.size;
        this.calls.set(event.index, index);
        const call = { index, id: event.toolUseId, type: "function", function: { name: event.name, arguments: "" } };
        return [this.chunk({ tool_calls: [call] }, null)];
      }
      case "tool_use_input": {
        const index = this.calls.get(event.index);
        if (index === undefined || !event.partialJson) {
          return [];
        }
        return [this.chunk({ tool_calls: [{ index, function: { arguments: event.partialJson } }] }, null)];
      }
      case "message_stop":
        this.stop = event.stopReason;
        return [];
      case "usage":
        this.usage = event.usage;
        return [];
      case "reasoning":
      case "content_stop":
      case "unrecognised":
        // reasoning has no place in this format; a content stop closes nothing here; an unrecognised frame has no wire form
        return [];
      default:
        return assertNever(event, "stream event");
    }
  }

  end(generation: AiTurn): Uint8Array[] {
    const reason = FINISH_REASONS[this.stop ?? generation.stopReason] ?? "stop";
    const out = [this.chunk({}, reason)];
    if (this.options.includeUsage === true) {
      out.push(
        sseData({
          id: this.options.messageId,
          object: "chat.completion.chunk",
          created: this.created(),
          model: this.options.model,
          choices: [],
          usage: usageOf(generation.usage ?? this.usage),
        }),
      );
    }
    out.push(sseData("[DONE]"));
    return out;
  }
}

/**
 * The model's stream as Chat Completions events, to `data: [DONE]`. A failure after it began is a `data: {"error": ...}`
 * event, and the stream ends there (no `[DONE]`).
 */
export async function* encodeChatStream(
  events: AsyncIterable<AiStreamEvent>,
  options: EncodeOptions,
): AsyncGenerator<Uint8Array, void, undefined> {
  const encoded = new ChatStreamEncoder(options);
  for (const chunk of encoded.start()) {
    yield chunk;
  }
  for await (const event of events) {
    if (isAiCallError(event)) {
      yield sseData(openAiFailure(event)[1]);
      return;
    }
    if (isAiTurn(event)) {
      for (const chunk of encoded.end(event)) {
        yield chunk;
      }
      return;
    }
    for (const chunk of encoded.feed(event)) {
      yield chunk;
    }
  }
}

/** A whole answer, for a request that did not ask for a stream. */
export function encodeChatMessage(generation: AiTurn, options: EncodeOptions): Record<string, unknown> {
  const text = generation.message.content.flatMap((part) => (part.kind === "text" && part.text ? [part.text] : [])).join("");
  const calls = generation.message.content.flatMap((part) =>
    part.kind === "tool_use"
      ? [{ id: part.toolUseId, type: "function", function: { name: part.name, arguments: JSON.stringify(part.input) } }]
      : [],
  );
  const message: Record<string, unknown> = { role: "assistant", content: text || (calls.length > 0 ? null : ""), refusal: null };
  if (calls.length > 0) {
    message.tool_calls = calls;
  }
  return {
    id: options.messageId,
    object: "chat.completion",
    created: options.created ?? Math.floor(Date.now() / 1000),
    model: options.model,
    choices: [{ index: 0, message, logprobs: null, finish_reason: FINISH_REASONS[generation.stopReason] ?? "stop" }],
    usage: usageOf(generation.usage),
  };
}

/** The Chat Completions codec: `POST /v1/chat/completions`. */
export const openAiChatCodec: IGatewayCodec = {
  name: "openai-chat",
  paths: ["/v1/chat/completions"],
  decode: decodeChatRequest,
  encodeMessage: encodeChatMessage,
  encodeStream: encodeChatStream,
  errorBody: (error: AiCallError): GatewayFailure => openAiFailure(error),
  requestErrorBody: openAiRequestError,
  statusBody: openAiStatus,
};
