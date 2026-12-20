import { type AiCallError, assertNever, AiStopReason, isAiCallError, type AiTurn, AiRole, type AiStreamEvent } from "@agent-harness/core";
import { isAiTurn } from "@agent-harness/core/generation/Result";
import type { AiUsage } from "@agent-harness/core/generation/Result";
import type { AiContent } from "@agent-harness/core/Messages";
import type { AiTool } from "@agent-harness/core/ToolDefinition";
import { Conversation, GatewayRequestError, argumentsOf, failureClass, isRecord, promptTokens, sse, str } from "../Codec";
import type { EncodeOptions, GatewayFailure, GatewayRequest, IGatewayCodec } from "../Codec";
import { imagePart, limitOf, openAiFailure, openAiRequestError, openAiStatus, samplingKnobs, textOf, toolChoiceOf, toolOf } from "./OpenAiCommon";
import { isMcpNamespace } from "@agent-harness/core/McpNames";

/**
 * OpenAI's Responses API as Agent Harness types (`POST /v1/responses`): what Codex sends, decoded to the canonical request,
 * and a model's stream encoded as the typed events Codex reads. Sources and what is verified: `docs/MODEL_GATEWAY.md`.
 *
 * Request: `instructions` and `developer` / `system` items are the system text; `input` is a string or a list of items:
 * `message` (user, assistant), `function_call` (an assistant tool call: `call_id`, `name`, `arguments` as a JSON string)
 * and `function_call_output` (its result). Consecutive items of one role become one message, so parallel calls and their
 * results stay paired. `reasoning` items are OpenAI's own (encrypted) and are dropped; so are item types this gateway has
 * no equivalent for. `function` tools are taken, and so are the tools of a `namespace` named `mcp__*` (how Codex offers an MCP server's tools: found live, they were dropped
 * and the model was never offered one of ours): each is flattened to `<namespace>__<tool>`, and a call to it is written back as the tool in its
 * namespace. `web_search`, `custom` and the other namespaces are left out.
 *
 * Response: `response.created`, `response.in_progress`, then per output item `response.output_item.added`, its part and
 * delta events, and `response.output_item.done`, then `response.completed` (`response.incomplete` when the model ran out
 * of output, `response.failed` when the call failed after the stream began). Every event has a `sequence_number`.
 * Codex acts on `response.output_item.done` and reads `response.id` and `usage` from the completed event.
 */

const INCOMPLETE_REASONS: Readonly<Record<string, string>> = {
  [AiStopReason.MaxTokens]: "max_output_tokens",
  [AiStopReason.ContextWindow]: "max_output_tokens",
  [AiStopReason.ContentFilter]: "content_filter",
  [AiStopReason.Refusal]: "content_filter",
};

// ── request ────────────────────────────────────────────────────────────────────

/** A Responses request as the canonical form. Throws `GatewayRequestError` for one that is not a request. */
export function decodeResponsesRequest(body: unknown): GatewayRequest {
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
  const conversation = new Conversation();
  conversation.instruct(str(body.instructions));
  const input = body.input;
  if (typeof input === "string") {
    conversation.user(input ? [{ kind: "text", text: input }] : []);
  } else if (Array.isArray(input)) {
    input.forEach((item: unknown, at: number) => {
      if (!isRecord(item)) {
        throw new GatewayRequestError(`input[${at}] is not an object`);
      }
      readItem(conversation, item, `input[${at}]`);
    });
  } else {
    throw new GatewayRequestError("`input` must be a string or a list of items");
  }
  const first = conversation.messages[0];
  if (first === undefined) {
    throw new GatewayRequestError("no input carries anything to send");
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
  return {
    model: str(body.model),
    system: conversation.system,
    messages: [...conversation.messages],
    tools,
    maxTokens: limitOf(body.max_output_tokens, "max_output_tokens"),
    stream: body.stream === true,
    knobs,
    cached: new Set(),
    includeUsage: false,
    namespaces: namespacesOf(body.tools),
  };
}

function readItem(conversation: Conversation, item: Record<string, unknown>, where: string): void {
  const type = item.type === undefined ? "message" : str(item.type);
  if (type === "message") {
    switch (item.role) {
      case "system":
      case "developer":
        conversation.instruct(textOf(item.content));
        return;
      case "user":
        conversation.user(userParts(item.content, where));
        return;
      case "assistant": {
        const text = textOf(item.content);
        conversation.assistant(text ? [{ kind: "text", text }] : []);
        return;
      }
      default:
        throw new GatewayRequestError(`${where}: unknown role ${JSON.stringify(str(item.role))}`);
    }
  }
  if (type === "function_call") {
    if (!item.call_id || !item.name) {
      throw new GatewayRequestError(`${where}: a function_call needs a call_id and a name`);
    }
    conversation.assistant([
      {
        kind: "tool_use",
        toolUseId: String(item.call_id),
        name: typeof item.namespace === "string" && item.namespace !== "" ? flat(item.namespace, String(item.name)) : String(item.name),
        input: argumentsOf(item.arguments, where),
      },
    ]);
    return;
  }
  if (type === "function_call_output") {
    if (!item.call_id) {
      throw new GatewayRequestError(`${where}: a function_call_output names no call_id`);
    }
    conversation.toolResult(String(item.call_id), outputText(item.output));
  }
  // `reasoning` (OpenAI's own, encrypted), `item_reference` and the hosted tools' items: nothing to replay to another model
}

function outputText(output: unknown): string {
  if (Array.isArray(output)) {
    return output
      .filter(isRecord)
      .map((part) => (part.type === "input_text" || part.type === "text" ? str(part.text) : `[${str(part.type)} omitted]`))
      .join("\n");
  }
  return output === undefined || output === null ? "" : typeof output === "string" ? output : JSON.stringify(output);
}

function userParts(content: unknown, where: string): AiContent[] {
  if (typeof content === "string") {
    return content ? [{ kind: "text", text: content }] : [];
  }
  if (!Array.isArray(content)) {
    throw new GatewayRequestError(`${where}.content must be a string or a list of parts`);
  }
  return content.filter(isRecord).flatMap((part): AiContent[] => {
    if (part.type === "input_text" || part.type === "text") {
      const text = str(part.text);
      return text ? [{ kind: "text", text }] : [];
    }
    if (part.type === "input_image") {
      return [imagePart(str(part.image_url))];
    }
    return [{ kind: "text", text: `[${str(part.type) || "unknown"} content not supported by this model]` }];
  });
}

function* toolsOf(tools: unknown): Generator<AiTool> {
  if (!Array.isArray(tools)) {
    return;
  }
  for (const tool of tools) {
    if (isRecord(tool) && tool.type === "function" && tool.name) {
      yield toolOf(String(tool.name), tool.description, tool.parameters);
    } else if (isRecord(tool) && tool.type === "namespace" && isOurs(tool.name) && Array.isArray(tool.tools)) {
      for (const inner of tool.tools) {
        if (isRecord(inner) && inner.type === "function" && inner.name) {
          yield toolOf(flat(String(tool.name), String(inner.name)), inner.description, inner.parameters);
        }
      }
    }
  }
}

/** An MCP server's namespace: `mcp__<server>`. */
function isOurs(name: unknown): name is string {
  return typeof name === "string" && isMcpNamespace(name);
}

function flat(namespace: string, tool: string): string {
  return `${namespace.replace(/_+$/, "")}__${tool}`;
}

function namespacesOf(tools: unknown): string[] {
  return Array.isArray(tools) ? tools.flatMap((tool) => (isRecord(tool) && tool.type === "namespace" && isOurs(tool.name) ? [String(tool.name)] : [])) : [];
}

/** `mcp__atlas__session_search` as `{ namespace: "mcp__atlas", name: "session_search" }` when `mcp__atlas` was a namespace of the request. */
function inNamespace(name: string, namespaces: readonly string[] | undefined): Record<string, string> {
  const own = (namespaces ?? []).find((space) => name.startsWith(`${space.replace(/_+$/, "")}__`));
  return own === undefined ? { name } : { namespace: own, name: name.slice(own.replace(/_+$/, "").length + 2) };
}

// ── response ───────────────────────────────────────────────────────────────────

function usageOf(usage: AiUsage | null | undefined): Record<string, unknown> {
  const input = usage === null || usage === undefined ? 0 : promptTokens(usage);
  const output = usage?.outputTokens ?? 0;
  return {
    input_tokens: input,
    input_tokens_details: { cached_tokens: usage?.cacheReadTokens ?? 0 },
    output_tokens: output,
    output_tokens_details: { reasoning_tokens: 0 },
    total_tokens: input + output,
  };
}

type Item = Record<string, unknown>;

/** One output item while it fills. */
type Open = {
  readonly kind: "message" | "function_call" | "reasoning";
  readonly outputIndex: number;
  readonly id: string;
  readonly callId: string;
  readonly name: string;
  text: string;
  closed: boolean;
};

function responseObject(
  options: EncodeOptions,
  status: string,
  output: readonly Item[],
  extra: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> {
  return {
    id: options.messageId,
    object: "response",
    created_at: options.created ?? Math.floor(Date.now() / 1000),
    status,
    model: options.model,
    output,
    usage: null,
    error: null,
    incomplete_details: null,
    ...extra,
  };
}

/** Our deltas as the Responses API's typed events, numbered, with the output items they build. */
export class ResponsesStreamEncoder {
  // our block index -> the output item it builds
  private readonly blocks = new Map<number, Open>();
  private readonly output: Item[] = [];
  private sequence = 0;
  private stop: string | null = null;
  private usage: AiUsage | null = null;

  constructor(private readonly options: EncodeOptions) {}

  private event(type: string, data: Readonly<Record<string, unknown>>): Uint8Array {
    const sequence = this.sequence;
    this.sequence += 1;
    return sse(type, { type, ...data, sequence_number: sequence });
  }

  start(): Uint8Array[] {
    const response = responseObject(this.options, "in_progress", []);
    return [this.event("response.created", { response }), this.event("response.in_progress", { response })];
  }

  feed(event: AiStreamEvent): Uint8Array[] {
    if (isAiCallError(event) || isAiTurn(event)) {
      return [];
    }
    switch (event.kind) {
      case "text":
        return this.text(event.index, event.text);
      case "reasoning":
        return event.text ? this.reasoning(event.index, event.text) : [];
      case "tool_use_start":
        return this.callStart(event.index, event.toolUseId, event.name);
      case "tool_use_input":
        return this.callInput(event.index, event.partialJson);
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

  /** The end of a stream that finished: blocks left open are closed, then `completed` or `incomplete`. */
  end(generation: AiTurn): Uint8Array[] {
    const out = [...this.blocks.keys()].flatMap((index) => this.close(index));
    const reason = INCOMPLETE_REASONS[this.stop ?? generation.stopReason];
    const usage = usageOf(generation.usage ?? this.usage);
    if (reason === undefined) {
      out.push(this.event("response.completed", { response: responseObject(this.options, "completed", this.output, { usage }) }));
    } else {
      const response = responseObject(this.options, "incomplete", this.output, { usage, incomplete_details: { reason } });
      out.push(this.event("response.incomplete", { response }));
    }
    return out;
  }

  /** The end of a stream whose call failed after it began. */
  fail(error: AiCallError): Uint8Array[] {
    const out = [...this.blocks.keys()].flatMap((index) => this.close(index));
    const code = { context: "context_length_exceeded", throttle: "rate_limit_exceeded" }[failureClass(error) as "context"] ?? "server_error";
    const failed = responseObject(this.options, "failed", this.output, { error: { code, message: error.message } });
    out.push(this.event("response.failed", { response: failed }));
    return out;
  }

  private open(index: number, kind: Open["kind"], prefix: string, callId = "", name = ""): Open {
    const outputIndex = this.blocks.size;
    const opened: Open = { kind, outputIndex, id: `${prefix}_${this.options.messageId}_${outputIndex}`, callId, name, text: "", closed: false };
    this.blocks.set(index, opened);
    return opened;
  }

  private text(index: number, text: string): Uint8Array[] {
    const out: Uint8Array[] = [];
    let block = this.blocks.get(index);
    if (block === undefined) {
      block = this.open(index, "message", "msg");
      const item = { type: "message", id: block.id, role: "assistant", status: "in_progress", content: [] };
      out.push(this.event("response.output_item.added", { output_index: block.outputIndex, item }));
      const part = { type: "output_text", text: "", annotations: [] };
      out.push(this.event("response.content_part.added", { item_id: block.id, output_index: block.outputIndex, content_index: 0, part }));
    }
    block.text += text;
    out.push(this.event("response.output_text.delta", { item_id: block.id, output_index: block.outputIndex, content_index: 0, delta: text }));
    return out;
  }

  private reasoning(index: number, text: string): Uint8Array[] {
    const out: Uint8Array[] = [];
    let block = this.blocks.get(index);
    if (block === undefined) {
      block = this.open(index, "reasoning", "rs");
      out.push(this.event("response.output_item.added", { output_index: block.outputIndex, item: { type: "reasoning", id: block.id, summary: [] } }));
      const part = { type: "summary_text", text: "" };
      out.push(this.event("response.reasoning_summary_part.added", { item_id: block.id, output_index: block.outputIndex, summary_index: 0, part }));
    }
    block.text += text;
    out.push(this.event("response.reasoning_summary_text.delta", { item_id: block.id, output_index: block.outputIndex, summary_index: 0, delta: text }));
    return out;
  }

  private callStart(index: number, callId: string, name: string): Uint8Array[] {
    if (this.blocks.has(index)) {
      return [];
    }
    const block = this.open(index, "function_call", "fc", callId, name);
    const item = { type: "function_call", id: block.id, call_id: callId, ...inNamespace(name, this.options.namespaces), arguments: "", status: "in_progress" };
    return [this.event("response.output_item.added", { output_index: block.outputIndex, item })];
  }

  private callInput(index: number, partial: string): Uint8Array[] {
    const block = this.blocks.get(index);
    if (block === undefined || block.kind !== "function_call" || !partial) {
      return [];
    }
    block.text += partial;
    return [this.event("response.function_call_arguments.delta", { item_id: block.id, output_index: block.outputIndex, delta: partial })];
  }

  private close(index: number): Uint8Array[] {
    const block = this.blocks.get(index);
    if (block === undefined || block.closed) {
      return [];
    }
    block.closed = true;
    const where = { item_id: block.id, output_index: block.outputIndex };
    if (block.kind === "message") {
      const part = { type: "output_text", text: block.text, annotations: [] };
      const item = { type: "message", id: block.id, role: "assistant", status: "completed", content: [part] };
      this.output[block.outputIndex] = item;
      return [
        this.event("response.output_text.done", { ...where, content_index: 0, text: block.text }),
        this.event("response.content_part.done", { ...where, content_index: 0, part }),
        this.event("response.output_item.done", { output_index: block.outputIndex, item }),
      ];
    }
    if (block.kind === "reasoning") {
      const summary = [{ type: "summary_text", text: block.text }];
      const item = { type: "reasoning", id: block.id, summary };
      this.output[block.outputIndex] = item;
      return [
        this.event("response.reasoning_summary_text.done", { ...where, summary_index: 0, text: block.text }),
        this.event("response.reasoning_summary_part.done", { ...where, summary_index: 0, part: summary[0] }),
        this.event("response.output_item.done", { output_index: block.outputIndex, item }),
      ];
    }
    const args = block.text || "{}";
    const item = { type: "function_call", id: block.id, call_id: block.callId, ...inNamespace(block.name, this.options.namespaces), arguments: args, status: "completed" };
    this.output[block.outputIndex] = item;
    return [
      this.event("response.function_call_arguments.done", { ...where, name: block.name, arguments: args }),
      this.event("response.output_item.done", { output_index: block.outputIndex, item }),
    ];
  }
}

/** The model's stream as Responses events, from `response.created` to `response.completed` (or `incomplete`, `failed`). */
export async function* encodeResponsesStream(
  events: AsyncIterable<AiStreamEvent>,
  options: EncodeOptions,
): AsyncGenerator<Uint8Array, void, undefined> {
  const encoded = new ResponsesStreamEncoder(options);
  for (const chunk of encoded.start()) {
    yield chunk;
  }
  for await (const event of events) {
    if (isAiCallError(event)) {
      for (const chunk of encoded.fail(event)) {
        yield chunk;
      }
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
export function encodeResponsesMessage(generation: AiTurn, options: EncodeOptions): Record<string, unknown> {
  const output: Item[] = [];
  generation.message.content.forEach((part) => {
    const id = (prefix: string): string => `${prefix}_${options.messageId}_${output.length}`;
    if (part.kind === "text" && part.text) {
      const content = [{ type: "output_text", text: part.text, annotations: [] }];
      output.push({ type: "message", id: id("msg"), role: "assistant", status: "completed", content });
    } else if (part.kind === "reasoning" && part.text) {
      output.push({ type: "reasoning", id: id("rs"), summary: [{ type: "summary_text", text: part.text }] });
    } else if (part.kind === "tool_use") {
      const args = JSON.stringify(part.input);
      output.push({ type: "function_call", id: id("fc"), call_id: part.toolUseId, ...inNamespace(part.name, options.namespaces), arguments: args, status: "completed" });
    }
  });
  const reason = INCOMPLETE_REASONS[generation.stopReason];
  const usage = usageOf(generation.usage);
  if (reason === undefined) {
    return responseObject(options, "completed", output, { usage });
  }
  return responseObject(options, "incomplete", output, { usage, incomplete_details: { reason } });
}

/** The Responses codec: `POST /v1/responses`. */
export const openAiResponsesCodec: IGatewayCodec = {
  name: "openai-responses",
  paths: ["/v1/responses"],
  decode: decodeResponsesRequest,
  encodeMessage: encodeResponsesMessage,
  encodeStream: encodeResponsesStream,
  errorBody: (error: AiCallError): GatewayFailure => openAiFailure(error),
  requestErrorBody: openAiRequestError,
  statusBody: openAiStatus,
};
