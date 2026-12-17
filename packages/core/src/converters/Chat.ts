/**
 * The pure pair between the stored transcript and the chat shape: `toChatMessages` / `toChatRequest` (the messages, system,
 * tools and settings of one call, a `ChatInput`, to a `ChatRequest`) and `fromChatResult` (a `ChatResult` to an `AiTurn`). No I/O: a file that needs fetching
 * (`stored_file`) is a refusal here, because a resolver turns it into bytes before this runs.
 *
 * What the chat shape has no slot for stays out: `extension` and `embedding` parts, a tool result's `isError`, a message's
 * `id` and `caller`. A `cache_point` part is `cache_control` on the part before it; a reasoning block is a
 * `reasoning_details` entry that keeps its signature, so the replay survives the trip.
 */

import { AiCacheTtl, AiContentKind, AiMessageSchema, AiRole, aiFileMedium, aiIsDisplayOnlyPart } from "../Messages";
import type { AiCachePoint, AiContent, AiFile, AiMessage, AiReasoning } from "../Messages";
import { AiCallErrorKind } from "../Errors";
import type { AiCallError } from "../Errors";
import { AiErrorCode } from "../ErrorCodes";
import { AiFileMedium } from "../Media";
import { AiTurnSchema, AiStopReason, aiCallError } from "../generation/Result";
import type { AiTurn } from "../generation/Result";
import { AiReasoningEffort } from "../generation/Settings";
import type { AiResolvedTextSettings } from "../generation/Settings";
import type { AiTool } from "../ToolDefinition";
import {
  ChatFinishReason,
  ChatPartType,
  ChatRole,
  ReasoningDetailType,
  fail,
  ok,
} from "./Converter";
import type { ChatRequest, ChatResult, ConversionRefusal, Result } from "./Converter";
import { usageFromChat } from "./Usage";

type ChatMessage = ChatRequest["messages"][number];
type ChatPart = { type: string; text?: string; cache_control?: { type: string; ttl?: string }; [key: string]: unknown };
type ReasoningDetail = NonNullable<Extract<ChatMessage, { role: "assistant" }>["reasoning_details"]>[number];
type ChatTool = NonNullable<ChatRequest["tools"]>[number];

/** The `format` a reasoning detail carries for a block of this `origin` (the family that wrote it). */
export const REASONING_FORMATS: Readonly<Record<string, string>> = { anthropic: "anthropic-claude-v1" };

const ORIGIN_OF_FORMAT: ReadonlyMap<string, string> = new Map(Object.entries(REASONING_FORMATS).map(([origin, format]) => [format, origin]));

const EPHEMERAL = "ephemeral";
const FUNCTION_TOOL = "function";
const JSON_OBJECT_ERROR = "tool call arguments are not a JSON object";

function refusal(field: string, message: string): ConversionRefusal {
  return { field, message };
}

// -- reasoning --------------------------------------------------------------------------------------------------------

/** A reasoning block as a `reasoning_details` entry: a signed or plain text block, or an opaque redacted one. */
export function reasoningToDetail(part: AiReasoning, index: number): ReasoningDetail {
  const format = part.origin === null ? undefined : (REASONING_FORMATS[part.origin] ?? part.origin);
  const base = { index, ...(format === undefined ? {} : { format }) };
  if (part.redactedData !== null) {
    return { ...base, type: ReasoningDetailType.Encrypted, data: part.redactedData };
  }
  return { ...base, type: ReasoningDetailType.Text, text: part.text, signature: part.signature };
}

/** A `reasoning_details` entry back to a reasoning block (`null` for one carrying nothing a block can hold). */
export function reasoningFromDetail(detail: ReasoningDetail): AiReasoning | null {
  const format = (detail as { format?: string | null }).format;
  const origin = format === undefined || format === null ? null : (ORIGIN_OF_FORMAT.get(format) ?? format);
  let part: Partial<AiReasoning> | null = null;
  if (detail.type === ReasoningDetailType.Encrypted) {
    part = { text: "", signature: null, redactedData: detail.data };
  } else if (detail.type === ReasoningDetailType.Text) {
    part = { text: detail.text ?? "", signature: detail.signature ?? null, redactedData: null };
  } else if (detail.type === ReasoningDetailType.Summary) {
    part = { text: detail.summary, signature: null, redactedData: null };
  }
  if (part === null || (!part.text && part.redactedData === null && part.signature === null)) {
    return null;
  }
  return { kind: AiContentKind.Reasoning, origin, ...part } as AiReasoning;
}

// -- files ------------------------------------------------------------------------------------------------------------

function toBase64(data: Uint8Array): string {
  return Buffer.from(data).toString("base64");
}

function filePart(file: AiFile, field: string): Result<ChatPart, ConversionRefusal> {
  const medium = aiFileMedium(file);
  const source = file.source;
  if (source.kind === "stored_file") {
    return fail(refusal(field, "a stored_file is resolved to bytes before conversion"));
  }
  if (source.kind === "provider_file") {
    return ok({ type: ChatPartType.File, file: { file_id: source.fileId, ...(file.name === null ? {} : { filename: file.name }) } });
  }
  if (medium === AiFileMedium.Audio) {
    if (source.kind !== "bytes") {
      return fail(refusal(field, "audio must be inline bytes"));
    }
    return ok({ type: ChatPartType.Audio, input_audio: { data: toBase64(source.data), format: file.mediaType.split("/")[1] ?? file.mediaType } });
  }
  const url = source.kind === "uri" ? source.uri : `data:${file.mediaType};base64,${toBase64(source.data)}`;
  if (medium === AiFileMedium.Image) {
    return ok({ type: ChatPartType.Image, image_url: { url } });
  }
  if (medium === AiFileMedium.Video) {
    return ok({ type: ChatPartType.Video, video_url: { url } });
  }
  return ok({ type: ChatPartType.File, file: { file_data: url, ...(file.name === null ? {} : { filename: file.name }) } });
}

// -- content ----------------------------------------------------------------------------------------------------------

/** The cache marker of a `cache_point` part. */
function cacheControl(point: AiCachePoint): { type: string; ttl?: string } {
  return point.ttl === undefined ? { type: EPHEMERAL } : { type: EPHEMERAL, ttl: point.ttl };
}

/** Parts of one message to chat parts; a `cache_point` marks the nearest text part before it. */
function contentParts(content: readonly AiContent[], field: string): Result<ChatPart[], ConversionRefusal> {
  const parts: ChatPart[] = [];
  for (const [i, part] of content.entries()) {
    if (aiIsDisplayOnlyPart(part)) {
      // the typed line of a prompt command is for the person: the model reads its expansion
      continue;
    }
    if (part.kind === AiContentKind.Text) {
      parts.push({ type: ChatPartType.Text, text: part.text });
    } else if (part.kind === AiContentKind.File) {
      const converted = filePart(part, `${field}.content[${i}]`);
      if (!converted.ok) {
        return converted;
      }
      parts.push(converted.value);
    } else if (part.kind === AiContentKind.CachePoint) {
      const target = [...parts].reverse().find((candidate) => candidate.type === ChatPartType.Text);
      if (target !== undefined) {
        target.cache_control = cacheControl(part);
      }
    }
  }
  return ok(parts);
}

/** One plain text part is a string; anything else stays parts. */
function compact(parts: ChatPart[]): string | ChatPart[] {
  const only = parts[0];
  return parts.length === 1 && only !== undefined && only.type === ChatPartType.Text && only.cache_control === undefined ? (only.text ?? "") : parts;
}

function assistantMessage(message: AiMessage, field: string): Result<ChatMessage, ConversionRefusal> {
  const parts = contentParts(message.content, field);
  if (!parts.ok) {
    return parts;
  }
  const details: ReasoningDetail[] = [];
  const calls: { id: string; type: string; function: { name: string; arguments: string } }[] = [];
  for (const part of message.content) {
    if (part.kind === AiContentKind.Reasoning) {
      details.push(reasoningToDetail(part, details.length));
    } else if (part.kind === AiContentKind.ToolUse) {
      calls.push({ id: part.toolUseId, type: FUNCTION_TOOL, function: { name: part.name, arguments: JSON.stringify(part.input) } });
    }
  }
  const out: Record<string, unknown> = { role: ChatRole.Assistant, content: parts.value.length === 0 ? null : compact(parts.value) };
  if (details.length > 0) {
    out.reasoning_details = details;
  }
  if (calls.length > 0) {
    out.tool_calls = calls;
  }
  return ok(out as ChatMessage);
}

function toolMessages(message: AiMessage, field: string): Result<ChatMessage[], ConversionRefusal> {
  const out: { role: string; tool_call_id: string; content: string | ChatPart[]; is_error?: true }[] = [];
  let pending: ChatPart[] | null = null;
  for (const [i, part] of message.content.entries()) {
    if (part.kind === AiContentKind.ToolResult) {
      pending = [{ type: ChatPartType.Text, text: part.output }];
      // `is_error` is a harness extension on the tool message: the chat shape has no slot for a failed result.
      out.push({ role: ChatRole.Tool, tool_call_id: part.toolUseId, content: pending, ...(part.isError ? { is_error: true as const } : {}) });
    } else if (pending !== null && part.kind === AiContentKind.File) {
      const converted = filePart(part, `${field}.content[${i}]`);
      if (!converted.ok) {
        return converted;
      }
      pending.push(converted.value);
    } else if (pending !== null && part.kind === AiContentKind.CachePoint) {
      const target = pending.find((candidate) => candidate.type === ChatPartType.Text);
      if (target !== undefined) {
        target.cache_control = cacheControl(part);
      }
    }
  }
  return ok(out.map((entry) => ({ ...entry, content: compact(entry.content as ChatPart[]) })) as ChatMessage[]);
}

/** The messages of a conversation to chat messages. Roles that are not sent are skipped. */
export function toChatMessages(messages: readonly AiMessage[]): Result<ChatMessage[], ConversionRefusal> {
  const out: ChatMessage[] = [];
  for (const [i, message] of messages.entries()) {
    const field = `messages[${i}]`;
    if (!message.role.sent) {
      continue;
    }
    if (message.role === AiRole.TOOL) {
      const converted = toolMessages(message, field);
      if (!converted.ok) {
        return converted;
      }
      out.push(...converted.value);
    } else if (message.role === AiRole.ASSISTANT) {
      const converted = assistantMessage(message, field);
      if (!converted.ok) {
        return converted;
      }
      out.push(converted.value);
    } else {
      const parts = contentParts(message.content, field);
      if (!parts.ok) {
        return parts;
      }
      out.push({ role: message.role.value, content: compact(parts.value) } as ChatMessage);
    }
  }
  return ok(out);
}

// -- the request ------------------------------------------------------------------------------------------------------

const TOOL_CHOICE_REQUIRED = "required";

/** The settings as the chat shape's fields: ranges are the spec's (temperature 0 to 2), reasoning `off` is effort `none`. */
export function settingsToChat(settings: AiResolvedTextSettings): Partial<ChatRequest> {
  const out: Record<string, unknown> = { max_completion_tokens: settings.maxOutputTokens };
  if (settings.temperature !== undefined) {
    out.temperature = settings.temperature;
  }
  if (settings.topP !== undefined) {
    out.top_p = settings.topP;
  }
  if (settings.stopSequences.length > 0) {
    out.stop = [...settings.stopSequences];
  }
  if (settings.seed !== undefined) {
    out.seed = settings.seed;
  }
  if (settings.responseFormat !== undefined) {
    out.response_format = settings.responseFormat;
  }
  if (settings.reasoning !== undefined) {
    out.reasoning =
      settings.reasoning === AiReasoningEffort.Off
        ? { effort: "none" }
        : settings.reasoningBudgetTokens === undefined
          ? { effort: settings.reasoning }
          : { effort: settings.reasoning, max_tokens: settings.reasoningBudgetTokens };
  } else if (settings.reasoningBudgetTokens !== undefined) {
    out.reasoning = { enabled: true, max_tokens: settings.reasoningBudgetTokens };
  }
  if (settings.toolChoice !== undefined) {
    out.tool_choice = settings.toolChoice.name === null ? TOOL_CHOICE_REQUIRED : { type: FUNCTION_TOOL, function: { name: settings.toolChoice.name } };
  }
  return out as Partial<ChatRequest>;
}

/**
 * Everything one chat call is made of, before it is a request: the stored transcript, the system message, the tools, the cache
 * boundaries after the system block and the last tool, and the resolved settings. A plain value: the rules over it are
 * `aiConversationIssue` (`generation/Transcript.ts`).
 */
export type ChatInput = {
  readonly system?: AiMessage | null;
  readonly messages: readonly AiMessage[];
  readonly tools?: readonly AiTool[];
  readonly systemCachePoint?: AiCachePoint;
  readonly toolsCachePoint?: AiCachePoint;
  readonly settings: AiResolvedTextSettings;
};

/**
 * A `ChatInput` as a `ChatRequest`: `model` is the settings' model id (the harness-level address or card; the client turns it into
 * the provider's wire id), and a settings `route` becomes the request's `models` and `provider`.
 */
export function toChatRequest(input: ChatInput, options: { readonly stream?: boolean } = {}): Result<ChatRequest, ConversionRefusal> {
  const settings = input.settings;
  const context = { system: input.system ?? null, messages: input.messages, tools: input.tools ?? [], systemCachePoint: input.systemCachePoint, toolsCachePoint: input.toolsCachePoint };
  const messages: ChatMessage[] = [];
  if (context.system !== null) {
    const parts = contentParts(context.system.content, "system");
    if (!parts.ok) {
      return parts;
    }
    if (context.systemCachePoint !== undefined) {
      const last = [...parts.value].reverse().find((part) => part.type === ChatPartType.Text);
      if (last !== undefined) {
        last.cache_control = cacheControl(context.systemCachePoint);
      }
    }
    messages.push({ role: ChatRole.System, content: compact(parts.value) } as ChatMessage);
  }
  const converted = toChatMessages(context.messages);
  if (!converted.ok) {
    return converted;
  }
  messages.push(...converted.value);
  const request: Record<string, unknown> = { model: settings.modelId, messages, ...settingsToChat(settings) };
  if (settings.route?.models !== undefined) {
    request.models = [...settings.route.models];
  }
  if (settings.route?.provider !== undefined) {
    request.provider = { ...settings.route.provider };
  }
  if (context.tools.length > 0) {
    const tools: ChatTool[] = context.tools.map(
      (tool) => ({ type: FUNCTION_TOOL, function: { name: tool.name, description: tool.description, parameters: tool.inputSchema } }) as ChatTool,
    );
    if (context.toolsCachePoint !== undefined) {
      tools[tools.length - 1] = { ...tools[tools.length - 1], cache_control: cacheControl(context.toolsCachePoint) } as ChatTool;
    }
    request.tools = tools;
  }
  if (options.stream === true) {
    request.stream = true;
  }
  return ok(request as ChatRequest);
}

// -- the result -------------------------------------------------------------------------------------------------------

/** The raw provider stop reasons that mean the conversation filled the window (a larger output cap does not help). */
export const CONTEXT_WINDOW_STOP_REASONS: ReadonlySet<string> = new Set(["model_context_window_exceeded"]);

export type FromChatOptions = {
  /** The provider's own stop reason, kept on the generation and used to tell a full window from a full output cap. */
  readonly providerStopReason?: string;
  /** The family that wrote any reasoning the result carries without a `format` of its own. */
  readonly origin?: string;
};

function stopReasonOf(finish: string | null | undefined, hasToolUse: boolean, refused: boolean, raw: string | undefined): AiStopReason {
  switch (finish) {
    case ChatFinishReason.ToolCalls:
      return hasToolUse ? AiStopReason.ToolUse : AiStopReason.EndTurn;
    case ChatFinishReason.Length:
      return raw !== undefined && CONTEXT_WINDOW_STOP_REASONS.has(raw) ? AiStopReason.ContextWindow : AiStopReason.MaxTokens;
    case ChatFinishReason.ContentFilter:
      return refused ? AiStopReason.Refusal : AiStopReason.ContentFilter;
    default:
      return hasToolUse ? AiStopReason.ToolUse : AiStopReason.EndTurn;
  }
}

function parseArguments(text: string): Record<string, unknown> | null {
  if (text.trim() === "") {
    return {};
  }
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** A `ChatResult` as an `AiTurn`, or the `AiCallError` that says why it is none (an `error` finish, a tool call whose arguments are not an object). */
export function fromChatResult(result: ChatResult, options: FromChatOptions = {}): AiTurn | AiCallError {
  const choice = result.choices[0];
  if (choice === undefined) {
    return aiCallError({ kind: AiCallErrorKind.Transport, code: AiErrorCode.InvalidOutput, message: "the result has no choice", retryable: true });
  }
  if (choice.finish_reason === ChatFinishReason.Error) {
    return aiCallError({ kind: AiCallErrorKind.Transport, code: AiErrorCode.InvalidOutput, message: "the provider ended the answer with an error", retryable: true });
  }
  const message = choice.message;
  const content: Record<string, unknown>[] = [];

  const details = message.reasoning_details ?? [];
  for (const detail of details) {
    const part = reasoningFromDetail(detail);
    if (part !== null) {
      content.push(options.origin !== undefined && part.origin === null ? { ...part, origin: options.origin } : part);
    }
  }
  if (details.length === 0 && message.reasoning) {
    content.push({ kind: AiContentKind.Reasoning, text: message.reasoning, origin: options.origin ?? null });
  }

  const refusalText = message.refusal ?? null;
  const items = typeof message.content === "string" ? [{ type: ChatPartType.Text, text: message.content } as ChatPart] : ((message.content ?? []) as ChatPart[]);
  for (const item of items) {
    if (item.type === ChatPartType.Text) {
      content.push({ kind: AiContentKind.Text, text: item.text ?? "" });
      if (item.cache_control !== undefined) {
        content.push(item.cache_control.ttl === AiCacheTtl.FiveMinutes || item.cache_control.ttl === AiCacheTtl.OneHour ? { kind: AiContentKind.CachePoint, ttl: item.cache_control.ttl } : { kind: AiContentKind.CachePoint });
      }
    }
  }
  if (refusalText !== null && refusalText !== "" && !content.some((part) => part.kind === AiContentKind.Text)) {
    content.push({ kind: AiContentKind.Text, text: refusalText });
  }

  let toolUses = 0;
  for (const call of message.tool_calls ?? []) {
    const input = parseArguments(call.function.arguments);
    if (input === null) {
      return aiCallError({
        kind: AiCallErrorKind.Request,
        code: AiErrorCode.MalformedToolInput,
        message: `${call.function.name}: ${JSON_OBJECT_ERROR}`,
        retryable: false,
      });
    }
    content.push({ kind: AiContentKind.ToolUse, toolUseId: call.id, name: call.function.name, input });
    toolUses += 1;
  }
  if (!content.some((part) => part.kind === AiContentKind.Text || part.kind === AiContentKind.ToolUse)) {
    content.push({ kind: AiContentKind.Text, text: "" });
  }

  const stopReason = stopReasonOf(choice.finish_reason, toolUses > 0, refusalText !== null && refusalText !== "", options.providerStopReason);
  return AiTurnSchema.parse({
    message: AiMessageSchema.parse({ role: AiRole.ASSISTANT, content }),
    stopReason,
    usage: result.usage === undefined ? { inputTokens: 0, outputTokens: 0 } : usageFromChat(result.usage),
    ...(options.providerStopReason === undefined ? {} : { providerStopReason: options.providerStopReason }),
    ...(choice.logprobs === undefined ? {} : { logprobs: choice.logprobs }),
  });
}
