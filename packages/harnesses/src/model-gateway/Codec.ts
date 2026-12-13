import { AiCallErrorKind } from "@agent-harness/core/Errors";
import {
  type AiCallError,
  isAiCallError,
  type AiTurn,
  AiMessageSchema,
  AiRole,
  type AiMessage,
  type AiStreamEvent,
} from "@agent-harness/core";
import { isAiTurn } from "@agent-harness/core/generation/Result";
import type { AiUsage } from "@agent-harness/core/generation/Result";
import type { AiContent } from "@agent-harness/core/Messages";
import type { AiTool } from "@agent-harness/core/ToolDefinition";

/**
 * What every codec of the gateway shares: the canonical request, the codec contract, and a few pure helpers.
 *
 * The gateway has one internal form, agent-kit's own: the stored transcript's parts (system, messages, tools, knobs) on the way
 * in, which the gateway builds into the core `ChatRequest` (`toChatRequest`), and `AiStreamEvent` / `AiTurn` / `AiCallError`
 * (what the client's `ChatResult` becomes) on the way out. A codec is a set of pure functions between one wire
 * format and that form; it never calls a model and never touches the network (`Gateway.ts` does).
 */

/** A request the codec cannot make a context of: answered `400` in the format's own error shape. */
export class GatewayRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GatewayRequestError";
  }
}

/**
 * One request, decoded to the canonical form. `knobs` are the text settings it sets (camelCase, as `textSettings` takes
 * them), before the model's own rules apply (the gateway drops what the model does not take); `cached` names the indexes of
 * the messages the CLI marked for the cache (Anthropic only); `maxTokens` is `null` when the format leaves it optional.
 */
export type GatewayRequest = {
  readonly model: string;
  readonly system: string | null;
  readonly messages: readonly AiMessage[];
  readonly tools: readonly AiTool[];
  readonly maxTokens: number | null;
  readonly stream: boolean;
  readonly knobs: Readonly<Record<string, unknown>>;
  readonly cached: ReadonlySet<number>;
  /** Chat Completions: `stream_options.include_usage`, which decides whether the final usage chunk is sent. */
  readonly includeUsage: boolean;
  /** Responses: the namespaces whose tools were flattened to `<namespace>__<tool>` (Codex offers an MCP server's tools so), to be split again in the answer. */
  readonly namespaces?: readonly string[];
};

/** What the encoders are told of the answer they write. */
export type EncodeOptions = {
  readonly messageId: string;
  readonly model: string;
  /** Chat Completions: send the usage chunk (`stream_options.include_usage`). */
  readonly includeUsage?: boolean;
  /** OpenAI formats: the `created` time in seconds (now, unless a test fixes it). */
  readonly created?: number;
  /** Responses: the request's flattened namespaces (`GatewayRequest.namespaces`): a call to `<namespace>__<tool>` is written as the tool in its namespace. */
  readonly namespaces?: readonly string[];
};

/** A status and a JSON body. */
export type GatewayFailure = readonly [number, Record<string, unknown>];

/** One wire format of the gateway. Pure: no server, no model. */
export interface IGatewayCodec {
  /** `anthropic`, `openai-chat` or `openai-responses`. */
  readonly name: string;
  /** The paths (without a trailing slash) a model request of this format is `POST`ed to. */
  readonly paths: readonly string[];
  /** A path that only sizes a request (`/v1/messages/count_tokens`), when the format has one. */
  readonly countPath?: string;
  /** The request as the canonical form; throws `GatewayRequestError` for one that is not a request. */
  decode(body: unknown): GatewayRequest;
  /** A whole answer, for a request that did not ask for a stream. */
  encodeMessage(generation: AiTurn, options: EncodeOptions): Record<string, unknown>;
  /** The model's stream as the format's server-sent events, `Content-Type: text/event-stream`. */
  encodeStream(events: AsyncIterable<AiStreamEvent>, options: EncodeOptions): AsyncGenerator<Uint8Array, void, undefined>;
  /** The HTTP status and body for a failed call (before the stream began). */
  errorBody(error: AiCallError): GatewayFailure;
  /** The body for a `400` the codec's own `decode` threw. */
  requestErrorBody(message: string): Record<string, unknown>;
  /** The body for a request that carries no valid token (`401`), or for a path the gateway does not serve (`404`). */
  statusBody(status: 401 | 404, message: string): Record<string, unknown>;
  /** A token estimate for the count path; only a format with a `countPath` has one. */
  estimate?(body: Readonly<Record<string, unknown>>): number;
}

export type Block = Record<string, unknown>;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function str(value: unknown): string {
  return value === undefined || value === null || value === false || value === 0 || value === "" ? "" : String(value);
}

const encoder = new TextEncoder();

/** One server-sent event with an `event:` line (Anthropic, Responses). */
export function sse(event: string, data: Readonly<Record<string, unknown>>): Uint8Array {
  return encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

/** One server-sent event with only a `data:` line (Chat Completions): an object, or the literal `[DONE]`. */
export function sseData(data: Readonly<Record<string, unknown>> | "[DONE]"): Uint8Array {
  return encoder.encode(`data: ${data === "[DONE]" ? data : JSON.stringify(data)}\n\n`);
}

/** A tool's schema without `$schema`, or an empty object schema when the request gave none. */
export function schemaOf(raw: unknown): Record<string, unknown> {
  if (!isRecord(raw)) {
    return { type: "object", properties: {} };
  }
  return Object.fromEntries(Object.entries(raw).filter(([key]) => key !== "$schema"));
}

/** Whether a call failure means the prompt did not fit (all codecs report it in their own way). */
export const CONTEXT_CODES: ReadonlySet<string> = new Set(["context_overflow", "context_window_exceeded"]);

/** The class of a failed call, which each format spells in its own words. */
export type FailureClass = "context" | "throttle" | "overloaded" | "invalid" | "server";

export function failureClass(error: AiCallError): FailureClass {
  if (CONTEXT_CODES.has(error.code)) {
    return "context";
  }
  if (error.kind === AiCallErrorKind.Throttle) {
    return "throttle";
  }
  if (error.kind === AiCallErrorKind.Transport && error.retryable) {
    return "overloaded";
  }
  if (error.kind === AiCallErrorKind.Request || error.kind === AiCallErrorKind.ContentFilter) {
    return "invalid";
  }
  return "server";
}

/** Total tokens the prompt held: the format's "input" counts cache reads and writes, ours keeps them apart. */
export function promptTokens(usage: AiUsage): number {
  return usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
}

/**
 * The messages of a conversation as it is read, one item at a time, for the formats that say a conversation as a flat
 * list (Chat Completions, Responses). Consecutive parts of one role are one message (an assistant's text and its parallel
 * tool calls), a `tool_result` goes in a `tool` message, and a system or developer message that is not first is user text
 * where it stands (a context keeps one system message).
 */
export class Conversation {
  readonly messages: AiMessage[] = [];
  private readonly instructions: string[] = [];

  /** System / developer text: the context's `system` while nothing else was said, else user text where it stands. */
  instruct(text: string): void {
    if (!text) {
      return;
    }
    if (this.messages.length === 0) {
      this.instructions.push(text);
    } else {
      this.add(AiRole.USER, [{ kind: "text", text }]);
    }
  }

  user(content: readonly AiContent[]): void {
    this.add(AiRole.USER, content);
  }

  assistant(content: readonly AiContent[]): void {
    this.add(AiRole.ASSISTANT, content);
  }

  toolResult(toolUseId: string, output: string, isError = false): void {
    this.add(AiRole.TOOL, [{ kind: "tool_result", toolUseId, output, isError }]);
  }

  get system(): string | null {
    return this.instructions.join("\n\n") || null;
  }

  private add(role: AiRole, content: readonly AiContent[]): void {
    if (content.length === 0) {
      return;
    }
    const last = this.messages[this.messages.length - 1];
    if (last !== undefined && last.role === role) {
      this.messages[this.messages.length - 1] = AiMessageSchema.parse({ role, content: [...last.content, ...content] });
      return;
    }
    this.messages.push(AiMessageSchema.parse({ role, content }));
  }
}

/** The JSON object a tool call's `arguments` string holds: a call whose arguments are not an object is a bad request. */
export function argumentsOf(raw: unknown, where: string): Record<string, unknown> {
  if (isRecord(raw)) {
    return { ...raw };
  }
  const text = str(raw);
  if (!text.trim()) {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new GatewayRequestError(`${where}: the arguments are not JSON`);
  }
  if (!isRecord(parsed)) {
    throw new GatewayRequestError(`${where}: the arguments are not a JSON object`);
  }
  return parsed;
}

/** A data URI's media type and base64 body, or `null` for anything else (a remote URL cannot be fetched here). */
export function dataUri(url: string): { readonly mediaType: string; readonly data: string } | null {
  const found = /^data:([^;,]+);base64,(.*)$/s.exec(url);
  return found === null ? null : { mediaType: found[1] ?? "", data: found[2] ?? "" };
}

/** The deltas a finished generation is made of, for a stream that delivered only its end (a fake; no binding does). */
export function deltasOf(generation: AiTurn): AiStreamEvent[] {
  const events: AiStreamEvent[] = [];
  generation.message.content.forEach((part, index) => {
    if (part.kind === "text" && part.text) {
      events.push({ kind: "text", index, text: part.text });
      events.push({ kind: "content_stop", index });
    } else if (part.kind === "reasoning") {
      events.push({ kind: "reasoning", index, text: part.text, signature: part.signature, redactedData: part.redactedData });
      events.push({ kind: "content_stop", index });
    } else if (part.kind === "tool_use") {
      events.push({ kind: "tool_use_start", index, toolUseId: part.toolUseId, name: part.name });
      events.push({ kind: "tool_use_input", index, partialJson: JSON.stringify(part.input) });
      events.push({ kind: "content_stop", index });
    }
  });
  events.push({ kind: "message_stop", stopReason: generation.stopReason });
  events.push({ kind: "usage", usage: generation.usage });
  return events;
}

/**
 * A model's stream with its content guaranteed: a stream that ends with the generation and no deltas before it is given
 * the deltas the generation is made of, so every codec writes the content it carries.
 */
export async function* withContent(events: AsyncIterable<AiStreamEvent>): AsyncGenerator<AiStreamEvent, void, undefined> {
  let said = false;
  for await (const event of events) {
    if (isAiCallError(event)) {
      yield event;
      continue;
    }
    if (isAiTurn(event)) {
      if (!said) {
        yield* deltasOf(event);
      }
    } else if (event.kind === "text" || event.kind === "reasoning" || event.kind === "tool_use_start") {
      said = true;
    }
    yield event;
  }
}
