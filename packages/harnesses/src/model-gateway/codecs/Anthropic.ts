import {
  repr,
  assertNever,
  roughTextTokens,
  type AiCallError,
  AiStopReason,
  isAiCallError,
  type AiTurn,
  AiMessageSchema,
  AiRole,
  type AiMessage,
  AiToolSchema,
  type AiStreamEvent,
} from "@agent-harness/core";
import { AiCallErrorKind } from "@agent-harness/core/Errors";
import { isAiTurn } from "@agent-harness/core/generation/Result";
import type { AiUsage } from "@agent-harness/core/generation/Result";
import { aiToolChoiceAny, aiToolChoiceNamed } from "@agent-harness/core/generation/Settings";
import type { AiToolChoice } from "@agent-harness/core/generation/Settings";
import { documentNameFrom } from "@agent-harness/core/Media";
import { AiFileSchema } from "@agent-harness/core/Messages";
import type { AiContent } from "@agent-harness/core/Messages";
import type { AiTool } from "@agent-harness/core/ToolDefinition";
import { CONTEXT_CODES, GatewayRequestError, isRecord, sse, str } from "../Codec";
import type { Block, EncodeOptions, GatewayFailure, GatewayRequest, IGatewayCodec } from "../Codec";

/**
 * Anthropic's Messages API as agent-kit's shapes: what Claude Code sends, decoded into a context, and a model's stream,
 * encoded back as the server-sent events Claude Code reads. Pure: no server and no model call (`Gateway.ts`).
 *
 * Claude Code speaks only this API. On Bedrock it sends Anthropic's own request body, which only Anthropic models take
 * (a partner model answers `400 Request metadata contains a value that violates the regular expression`), so a partner
 * model is reached through a local endpoint (`ANTHROPIC_BASE_URL`) that hands each request to the agent's client: one
 * Converse path for every model, with its region, cache points and reasoning rules (the client's catalogue).
 *
 * Recorded against Claude Code 2.1.293. What it sends that needs care:
 *
 * - **`system` messages inside `messages`** (the `mid-conversation-system` beta: the environment, a `<total_tokens>`
 *   note). A context keeps one system message, so each is said as user text where it stands: on the user message before
 *   it, else as a user message of its own.
 * - **Anthropic's own knobs** (`thinking`, `output_config.effort`, `context_management`, `metadata`) and the
 *   `x-anthropic-billing-header` system block mean nothing to another model: dropped. Reasoning a model returns is still
 *   streamed back as `thinking` blocks and replayed as reasoning, signature and all.
 * - **`cache_control`** marks where Claude Code wants a cache point; which messages carry one is kept
 *   (`GatewayRequest.cached`) and the gateway places them as the model allows.
 * - **A tool result's content** may be blocks: its text is kept, anything else is named in the text, since a tool result
 *   is text here.
 *
 * Deviation from the Python: a decoded message that our types refuse (a `ZodError`) is a `GatewayRequestError`
 * (a 400) here; Python let the `ValidationError` out of the decoder.
 */

/** Claude Code's first system block: not an instruction. */
export const BILLING_HEADER = "x-anthropic-billing-header:";

const STOP_REASONS: Readonly<Record<string, string>> = {
  [AiStopReason.EndTurn]: "end_turn",
  [AiStopReason.ToolUse]: "tool_use",
  [AiStopReason.MaxTokens]: "max_tokens",
  [AiStopReason.StopSequence]: "stop_sequence",
  [AiStopReason.ContextWindow]: "model_context_window_exceeded",
  [AiStopReason.ContentFilter]: "refusal",
  [AiStopReason.Refusal]: "refusal",
};

// What Claude Code reads in an error: its `type` decides whether it retries (`overloaded_error`, `rate_limit_error`,
// `api_error`), and "prompt is too long" in a 400 is what makes it compact the conversation.

// ── request ────────────────────────────────────────────────────────────────────

/** A Messages request as agent-kit's shapes. Throws `GatewayRequestError` for one that is not a request. */
export function decodeRequest(body: unknown): GatewayRequest {
  try {
    return decode(body);
  } catch (error) {
    if (error instanceof GatewayRequestError) {
      throw error;
    }
    const issues = (error as { issues?: readonly { message: string }[] }).issues;
    if (issues !== undefined) {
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
  const maxTokens = body.max_tokens;
  if (typeof maxTokens !== "number" || !Number.isInteger(maxTokens) || maxTokens <= 0) {
    throw new GatewayRequestError("`max_tokens` must be a positive integer");
  }
  const built = new Messages();
  raw.forEach((message: unknown, at: number) => {
    if (!isRecord(message)) {
      throw new GatewayRequestError(`messages[${at}] is not an object`);
    }
    built.add(String(message.role), blocksOf(message.content, `messages[${at}]`));
  });
  const first = built.messages[0];
  if (first === undefined) {
    throw new GatewayRequestError("no message carries anything to send");
  }
  if (first.role !== AiRole.USER) {
    throw new GatewayRequestError("the first message must be from the user");
  }
  return {
    model: str(body.model),
    system: systemOf(body.system),
    messages: [...built.messages],
    tools: [...toolsOf(body.tools)],
    maxTokens,
    stream: Boolean(body.stream),
    knobs: knobsOf(body),
    cached: new Set(built.cached),
    includeUsage: false,
  };
}

/**
 * Anthropic's messages as ours: a user message's tool results become a `tool` message before its other content, and a
 * mid-conversation `system` message is user text where it stands.
 */
class Messages {
  readonly messages: AiMessage[] = [];
  readonly cached = new Set<number>();

  add(role: string, blocks: readonly Block[]): void {
    if (role === "assistant") {
      this.append(AiRole.ASSISTANT, blocks.flatMap(assistantPart), blocks);
    } else if (role === "user") {
      const results = blocks.filter((block) => block.type === "tool_result");
      const rest = blocks.filter((block) => block.type !== "tool_result");
      this.append(AiRole.TOOL, results.map(toolResult), results);
      this.append(AiRole.USER, rest.flatMap(userPart), rest);
    } else if (role === "system") {
      const text = blocks
        .map(textOf)
        .filter((part) => part)
        .join("\n\n");
      if (text) {
        this.saidAsUser(text, marked(blocks));
      }
    } else {
      throw new GatewayRequestError(`unknown role ${repr(role)}`);
    }
  }

  private append(role: AiRole, content: readonly AiContent[], blocks: readonly Block[]): void {
    if (content.length === 0) {
      return;
    }
    this.messages.push(AiMessageSchema.parse({ role, content }));
    if (marked(blocks)) {
      this.cached.add(this.messages.length - 1);
    }
  }

  private saidAsUser(text: string, isMarked: boolean): void {
    const last = this.messages[this.messages.length - 1];
    if (last !== undefined && last.role === AiRole.USER) {
      this.messages[this.messages.length - 1] = AiMessageSchema.parse({
        role: AiRole.USER,
        content: [...last.content, { kind: "text", text }],
      });
      if (isMarked) {
        this.cached.add(this.messages.length - 1);
      }
      return;
    }
    this.append(AiRole.USER, [{ kind: "text", text }], isMarked ? [{ cache_control: {} }] : []);
  }
}

function blocksOf(content: unknown, where: string): Block[] {
  if (typeof content === "string") {
    return content ? [{ type: "text", text: content }] : [];
  }
  if (!Array.isArray(content)) {
    throw new GatewayRequestError(`${where}.content must be a string or a list of blocks`);
  }
  const blocks = content.filter(isRecord);
  if (blocks.length !== content.length) {
    throw new GatewayRequestError(`${where}.content holds something that is not a block`);
  }
  return blocks;
}

function marked(blocks: readonly Block[]): boolean {
  return blocks.some((block) => block.cache_control !== undefined && block.cache_control !== null);
}

function textOf(block: Block): string {
  return (block.type ?? "text") === "text" ? str(block.text) : "";
}

function userPart(block: Block): AiContent[] {
  const kind = block.type;
  if (kind === "text") {
    const text = str(block.text);
    return text ? [{ kind: "text", text }] : [];
  }
  if (kind === "image" || kind === "document") {
    return [fileOf(block)];
  }
  return [{ kind: "text", text: `[${String(kind)} content not supported by this model]` }];
}

/** An image or a document: inlined bytes as a file, a document's text as text, and anything else named. */
function fileOf(block: Block): AiContent {
  const source = isRecord(block.source) ? block.source : {};
  const kind = block.type;
  if (source.type === "text") {
    return { kind: "text", text: str(source.data) };
  }
  if (source.type === "base64" && source.data && source.media_type) {
    const name = kind === "document" ? documentNameFrom(str(block.title) || "document") : null;
    try {
      return AiFileSchema.parse({
        mediaType: String(source.media_type),
        source: { kind: "bytes", data: source.data },
        name,
      });
    } catch (error) {
      const issues = (error as { issues?: readonly { message: string }[] }).issues;
      const why = issues?.[0]?.message ?? (error instanceof Error ? error.message : String(error));
      return { kind: "text", text: `[${String(kind)} not passed on: ${why}]` };
    }
  }
  return { kind: "text", text: `[${String(kind)} from a ${str(source.type) || "unknown"} source not passed on]` };
}

function toolResult(block: Block): AiContent {
  const content = block.content;
  let output: string;
  if (Array.isArray(content)) {
    output = content
      .filter(isRecord)
      .map((part) => (part.type === "text" ? str(part.text) : `[${String(part.type)} omitted]`))
      .filter((part) => part)
      .join("\n");
  } else {
    output = content === undefined || content === null ? "" : String(content);
  }
  if (!block.tool_use_id) {
    throw new GatewayRequestError("a tool_result names no tool_use_id");
  }
  return { kind: "tool_result", toolUseId: String(block.tool_use_id), output, isError: Boolean(block.is_error) };
}

function assistantPart(block: Block): AiContent[] {
  const kind = block.type;
  if (kind === "text") {
    const text = str(block.text);
    return text ? [{ kind: "text", text }] : [];
  }
  if (kind === "thinking") {
    const text = str(block.thinking);
    const signature = str(block.signature) || null;
    return text || signature ? [{ kind: "reasoning", text, signature, redactedData: null, origin: null }] : [];
  }
  if (kind === "redacted_thinking") {
    return block.data ? [{ kind: "reasoning", text: "", signature: null, redactedData: String(block.data), origin: null }] : [];
  }
  if (kind === "tool_use") {
    return [
      {
        kind: "tool_use",
        toolUseId: str(block.id),
        name: str(block.name),
        input: isRecord(block.input) ? { ...block.input } : {},
      },
    ];
  }
  // A server tool's call and result (web search) ran at Anthropic: nothing to replay to another model.
  return [];
}

function systemOf(system: unknown): string | null {
  if (typeof system === "string") {
    return system || null;
  }
  if (!Array.isArray(system)) {
    return null;
  }
  const texts = system
    .filter(isRecord)
    .map(textOf)
    .filter((text) => text && !text.startsWith(BILLING_HEADER));
  return texts.join("\n\n") || null;
}

/** Client tools; a server tool (one with no `input_schema`: web search, code execution) runs at Anthropic: left out. */
function* toolsOf(tools: unknown): Generator<AiTool> {
  if (!Array.isArray(tools)) {
    return;
  }
  for (const tool of tools) {
    if (!isRecord(tool) || !isRecord(tool.input_schema)) {
      continue;
    }
    const schema = Object.fromEntries(Object.entries(tool.input_schema).filter(([key]) => key !== "$schema"));
    const name = str(tool.name);
    const parsed = AiToolSchema.safeParse({ name, description: str(tool.description) || name, inputSchema: schema });
    if (!parsed.success) {
      throw new GatewayRequestError(`tool ${repr(name)}: ${parsed.error.issues[0]?.message ?? "invalid"}`);
    }
    yield parsed.data;
  }
}

function knobsOf(body: Block): Record<string, unknown> {
  const knobs: Record<string, unknown> = {};
  if (typeof body.temperature === "number") {
    knobs.temperature = body.temperature;
  }
  if (typeof body.top_p === "number") {
    knobs.topP = body.top_p;
  }
  if (Array.isArray(body.stop_sequences) && body.stop_sequences.length > 0) {
    knobs.stopSequences = body.stop_sequences.filter((sequence) => sequence).map(String);
  }
  const choice = body.tool_choice;
  if (isRecord(choice)) {
    let chosen: AiToolChoice | null = null;
    if (choice.type === "any") {
      chosen = aiToolChoiceAny();
    } else if (choice.type === "tool" && choice.name) {
      chosen = aiToolChoiceNamed(String(choice.name));
    }
    if (chosen !== null) {
      knobs.toolChoice = chosen;
    }
  }
  return knobs;
}

/**
 * `/v1/messages/count_tokens`: an estimate (core's rough count, by character class) of what the request would send, since a partner
 * model has no counting endpoint. Claude Code uses it to decide when to compact, so it errs on the high side.
 */
export function estimateTokens(body: Readonly<Record<string, unknown>>): number {
  const sized = { system: body.system, messages: body.messages, tools: body.tools };
  return Math.max(1, roughTextTokens(JSON.stringify(sized)));
}

// ── response ───────────────────────────────────────────────────────────────────

function usageOf(usage: AiUsage | null | undefined): Record<string, number> {
  if (usage === null || usage === undefined) {
    return { input_tokens: 0, output_tokens: 0 };
  }
  return {
    input_tokens: usage.inputTokens,
    output_tokens: usage.outputTokens,
    cache_read_input_tokens: usage.cacheReadTokens,
    cache_creation_input_tokens: usage.cacheWriteTokens,
  };
}

export function messageStart(messageId: string, model: string): Uint8Array {
  return sse("message_start", {
    type: "message_start",
    message: {
      id: messageId,
      type: "message",
      role: "assistant",
      model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 0, output_tokens: 0 },
    },
  });
}

/**
 * Our deltas as Anthropic's content-block events. A block is started on its first delta (a `text`, `thinking`,
 * `redacted_thinking` or `tool_use` block, numbered in the order they start), stopped on a content stop, and any left
 * open is stopped at the end; the end is `message_delta` (stop reason and usage) and `message_stop`.
 */
export class StreamEncoder {
  // our block index -> Anthropic's
  private readonly blocks = new Map<number, number>();
  private readonly open = new Set<number>();
  private stop: string | null = null;
  private usage: AiUsage | null = null;

  feed(event: AiStreamEvent): Uint8Array[] {
    if (isAiCallError(event) || isAiTurn(event)) {
      return [];
    }
    switch (event.kind) {
      case "text":
        return [...this.start(event.index, { type: "text", text: "" }), this.delta(event.index, "text_delta", { text: event.text })];
      case "reasoning":
        return this.reasoning(event);
      case "tool_use_start":
        return this.start(event.index, { type: "tool_use", id: event.toolUseId, name: event.name, input: {} });
      case "tool_use_input":
        return [this.delta(event.index, "input_json_delta", { partial_json: event.partialJson })];
      case "content_stop":
        return this.close(event.index);
      case "message_stop":
        this.stop = event.stopReason;
        return [];
      case "usage":
        this.usage = event.usage;
        return [];
      case "unrecognised":
        // a frame a binding did not know is recorded by the call; it has no wire form here
        return [];
      default:
        return assertNever(event, "stream event");
    }
  }

  end(generation: AiTurn): Uint8Array[] {
    const out = [...this.open].sort((a, b) => a - b).flatMap((index) => this.close(index));
    const stop = this.stop ?? generation.stopReason;
    const usage = usageOf(generation.usage ?? this.usage);
    const delta = { stop_reason: STOP_REASONS[stop] ?? "end_turn", stop_sequence: null };
    out.push(sse("message_delta", { type: "message_delta", delta, usage }));
    out.push(sse("message_stop", { type: "message_stop" }));
    return out;
  }

  private reasoning(event: {
    readonly index: number;
    readonly text: string;
    readonly signature: string | null;
    readonly redactedData: string | null;
  }): Uint8Array[] {
    if (event.redactedData !== null && !this.blocks.has(event.index)) {
      return this.start(event.index, { type: "redacted_thinking", data: event.redactedData });
    }
    const out = this.start(event.index, { type: "thinking", thinking: "", signature: "" });
    if (event.text) {
      out.push(this.delta(event.index, "thinking_delta", { thinking: event.text }));
    }
    if (event.signature) {
      out.push(this.delta(event.index, "signature_delta", { signature: event.signature }));
    }
    return out;
  }

  private start(index: number, block: Readonly<Record<string, unknown>>): Uint8Array[] {
    if (this.blocks.has(index)) {
      return [];
    }
    this.blocks.set(index, this.blocks.size);
    this.open.add(index);
    return [sse("content_block_start", { type: "content_block_start", index: this.blocks.get(index), content_block: block })];
  }

  private delta(index: number, kind: string, value: Readonly<Record<string, string>>): Uint8Array {
    return sse("content_block_delta", {
      type: "content_block_delta",
      index: this.blocks.get(index),
      delta: { type: kind, ...value },
    });
  }

  private close(index: number): Uint8Array[] {
    if (!this.open.has(index)) {
      return [];
    }
    this.open.delete(index);
    return [sse("content_block_stop", { type: "content_block_stop", index: this.blocks.get(index) })];
  }
}

/**
 * The model's stream as Anthropic's events, from `message_start` to `message_stop`; a failure after it began is an
 * `error` event (Claude Code retries `overloaded_error` and `api_error`).
 */
export async function* encodeStream(
  events: AsyncIterable<AiStreamEvent>,
  options: { readonly messageId: string; readonly model: string },
): AsyncGenerator<Uint8Array, void, undefined> {
  const encoded = new StreamEncoder();
  yield messageStart(options.messageId, options.model);
  for await (const event of events) {
    if (isAiCallError(event)) {
      yield sse("error", errorBody(event)[1]);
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
export function encodeMessage(
  generation: AiTurn,
  options: { readonly messageId: string; readonly model: string },
): Record<string, unknown> {
  const content: Record<string, unknown>[] = [];
  for (const part of generation.message.content) {
    if (part.kind === "text" && part.text) {
      content.push({ type: "text", text: part.text });
    } else if (part.kind === "reasoning" && part.redactedData !== null) {
      content.push({ type: "redacted_thinking", data: part.redactedData });
    } else if (part.kind === "reasoning") {
      content.push({ type: "thinking", thinking: part.text, signature: part.signature ?? "" });
    } else if (part.kind === "tool_use") {
      content.push({ type: "tool_use", id: part.toolUseId, name: part.name, input: part.input });
    }
  }
  return {
    id: options.messageId,
    type: "message",
    role: "assistant",
    model: options.model,
    content,
    stop_reason: STOP_REASONS[generation.stopReason] ?? "end_turn",
    stop_sequence: null,
    usage: usageOf(generation.usage),
  };
}

/** The HTTP status and body Claude Code reads for a failed call. */
export function errorBody(error: AiCallError): readonly [number, Record<string, unknown>] {
  let status: number;
  let kind: string;
  let message: string;
  if (CONTEXT_CODES.has(error.code)) {
    [status, kind, message] = [400, "invalid_request_error", `prompt is too long: ${error.message}`];
  } else if (error.kind === AiCallErrorKind.Throttle) {
    [status, kind, message] = [429, "rate_limit_error", error.message];
  } else if (error.kind === AiCallErrorKind.Transport && error.retryable) {
    [status, kind, message] = [529, "overloaded_error", error.message];
  } else if (error.kind === AiCallErrorKind.Request || error.kind === AiCallErrorKind.ContentFilter) {
    [status, kind, message] = [400, "invalid_request_error", error.message];
  } else {
    [status, kind, message] = [500, "api_error", error.message];
  }
  return [status, { type: "error", error: { type: kind, message: `${message} (${error.code})` } }];
}

export function requestErrorBody(message: string): Record<string, unknown> {
  return { type: "error", error: { type: "invalid_request_error", message } };
}

/** The Anthropic Messages codec: `POST /v1/messages` and `POST /v1/messages/count_tokens`. */
export const anthropicCodec: IGatewayCodec = {
  name: "anthropic",
  paths: ["/v1/messages"],
  countPath: "/v1/messages/count_tokens",
  decode: decodeRequest,
  encodeMessage: (generation: AiTurn, options: EncodeOptions): Record<string, unknown> => encodeMessage(generation, options),
  encodeStream: (events: AsyncIterable<AiStreamEvent>, options: EncodeOptions): AsyncGenerator<Uint8Array, void, undefined> =>
    encodeStream(events, options),
  errorBody: (error: AiCallError): GatewayFailure => errorBody(error),
  requestErrorBody,
  statusBody: (status: 401 | 404, message: string): Record<string, unknown> => ({
    type: "error",
    error: { type: status === 401 ? "authentication_error" : "not_found_error", message },
  }),
  estimate: estimateTokens,
};
