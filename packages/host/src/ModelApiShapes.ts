/**
 * The OpenRouter shapes of the model API, built from what the client returns: pure functions, no I/O (docs/AUTH.md, "Model API seam").
 *
 * - `/chat/completions`: an `AiTurn` as a `ChatResult`, the client's deltas as `ChatStreamChunk`s.
 * - `/responses` and `/messages`: no provider converter reads these shapes, so a request is converted to a `ChatRequest` and the
 *   `ChatResult` back, for the text subset. A field that changes what the model does and cannot be carried is refused
 *   (`UnsupportedFields`); a pure hint is dropped and reported (`dropped`). Nothing required is dropped silently.
 * - `/models`, `/generation`: the catalogue's offerings and the call record as the generated schemas' objects.
 */

import {
  AiContentKind,
  AiStopReason,
  type AiTurn,
  ChatFinishReason,
  type ChatRequest,
  type ChatResult,
  type ChatStreamChunk,
  usageToChat,
} from "@agent-harness/core";
import type { MessagesRequest, MessagesResult, ResponsesRequest, ResponsesResult } from "@agent-harness/openrouter";
import type { ModelOffering } from "./methods/Models";
import { ModelApiKind } from "./ModelApi";

export type Dropped = { readonly field: string; readonly reason: string };

type Head = { readonly id: string; readonly model: string; readonly created: number };

/** The finish reason of the chat shape for a stop reason of the client. */
export function finishReasonOf(stop: AiTurn["stopReason"]): string {
  switch (stop) {
    case AiStopReason.ToolUse:
      return ChatFinishReason.ToolCalls;
    case AiStopReason.MaxTokens:
    case AiStopReason.ContextWindow:
      return ChatFinishReason.Length;
    case AiStopReason.ContentFilter:
    case AiStopReason.Refusal:
      return ChatFinishReason.ContentFilter;
    default:
      return ChatFinishReason.Stop;
  }
}

/** A turn as a chat result. */
export function chatResultOf(turn: AiTurn, head: Head): ChatResult {
  const texts: string[] = [];
  const reasoning: string[] = [];
  const toolCalls: { id: string; type: string; function: { name: string; arguments: string } }[] = [];
  for (const part of turn.message.content) {
    if (part.kind === AiContentKind.Text) {
      texts.push(part.text);
    } else if (part.kind === AiContentKind.Reasoning && part.text) {
      reasoning.push(part.text);
    } else if (part.kind === AiContentKind.ToolUse) {
      toolCalls.push({ id: part.toolUseId, type: "function", function: { name: part.name, arguments: JSON.stringify(part.input) } });
    }
  }
  return {
    id: head.id,
    object: "chat.completion",
    created: head.created,
    model: head.model,
    system_fingerprint: null,
    choices: [
      {
        index: 0,
        finish_reason: finishReasonOf(turn.stopReason),
        message: {
          role: "assistant",
          content: texts.join(""),
          ...(reasoning.length === 0 ? {} : { reasoning: reasoning.join("") }),
          ...(toolCalls.length === 0 ? {} : { tool_calls: toolCalls }),
        },
      },
    ],
    usage: usageToChat(turn.usage),
  };
}

/** One stream chunk: the head, a delta and (last) a finish reason. */
export function chunkOf(head: Head, delta: ChatStreamChunk["choices"][number]["delta"], finish: string | null = null): ChatStreamChunk {
  return { id: head.id, object: "chat.completion.chunk", created: head.created, model: head.model, choices: [{ index: 0, delta, finish_reason: finish }] };
}

// -- /responses and /messages ----------------------------------------------------------------------------------------------------

export type Converted = { readonly request: ChatRequest; readonly dropped: readonly Dropped[] };

/** A field that changes what the model does and that this API cannot carry. The route answers 400 `invalid_request`. */
export class UnsupportedFields extends Error {
  constructor(
    readonly fields: readonly string[],
    endpoint: string,
  ) {
    super(`${endpoint}: not supported on this API yet: ${fields.join(", ")}`);
  }
}

const RESPONSES_HINTS = ["metadata", "store", "service_tier", "prompt_cache_key", "prompt_cache_options", "safety_identifier", "user", "top_logprobs", "parallel_tool_calls", "truncation", "background", "provider", "trace", "session_id"];
const RESPONSES_CARRIED = ["model", "input", "instructions", "max_output_tokens", "temperature", "top_p", "stream"];
const MESSAGES_HINTS = ["metadata", "service_tier", "provider", "trace", "session_id", "cache_control", "top_k", "user"];
const MESSAGES_CARRIED = ["model", "messages", "system", "max_tokens", "temperature", "top_p", "stop_sequences", "stream"];

function split(body: Record<string, unknown>, carried: readonly string[], hints: readonly string[], endpoint: string): Dropped[] {
  const dropped: Dropped[] = [];
  const unsupported: string[] = [];
  for (const [key, value] of Object.entries(body)) {
    if (value === undefined || value === null || carried.includes(key)) {
      continue;
    }
    if (hints.includes(key)) {
      dropped.push({ field: key, reason: `${endpoint}: a hint this API does not act on` });
    } else {
      unsupported.push(key);
    }
  }
  if (unsupported.length > 0) {
    throw new UnsupportedFields(unsupported, endpoint);
  }
  return dropped;
}

/** The text of a content that is a string or a list of text parts of the given types; null when it holds anything else. */
function textOf(content: unknown, types: readonly string[]): string | null {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return null;
  }
  const texts: string[] = [];
  for (const part of content as { type?: string; text?: string }[]) {
    if (typeof part !== "object" || part === null || !types.includes(part.type ?? "") || typeof part.text !== "string") {
      return null;
    }
    texts.push(part.text);
  }
  return texts.join("");
}

export function responsesToChat(body: ResponsesRequest): Converted {
  const endpoint = "responses";
  const dropped = split(body as Record<string, unknown>, RESPONSES_CARRIED, RESPONSES_HINTS, endpoint);
  const messages: { role: string; content: string }[] = [];
  if (typeof body.instructions === "string" && body.instructions !== "") {
    messages.push({ role: "system", content: body.instructions });
  }
  const input = body.input as unknown;
  if (typeof input === "string") {
    messages.push({ role: "user", content: input });
  } else if (Array.isArray(input)) {
    for (const item of input as Record<string, unknown>[]) {
      const role = item["role"];
      const text = textOf(item["content"], ["input_text", "output_text", "text"]);
      const isMessage = item["type"] === undefined || item["type"] === "message";
      if (!isMessage || (role !== "user" && role !== "assistant" && role !== "system" && role !== "developer") || text === null) {
        throw new UnsupportedFields(["input (only text messages)"], endpoint);
      }
      messages.push({ role, content: text });
    }
  } else {
    throw new UnsupportedFields(["input"], endpoint);
  }
  const request = {
    model: body.model ?? "",
    messages,
    ...(body.max_output_tokens == null ? {} : { max_completion_tokens: body.max_output_tokens }),
    ...(body.temperature == null ? {} : { temperature: body.temperature }),
    ...(body.top_p == null ? {} : { top_p: body.top_p }),
  } as ChatRequest;
  return { request, dropped };
}

export function messagesToChat(body: MessagesRequest): Converted {
  const endpoint = "messages";
  const dropped = split(body as Record<string, unknown>, MESSAGES_CARRIED, MESSAGES_HINTS, endpoint);
  const messages: { role: string; content: string }[] = [];
  if (body.system != null) {
    const system = textOf(body.system, ["text"]);
    if (system === null) {
      throw new UnsupportedFields(["system (only text)"], endpoint);
    }
    messages.push({ role: "system", content: system });
  }
  for (const message of body.messages as { role: string; content: unknown }[]) {
    const text = textOf(message.content, ["text"]);
    if (text === null) {
      throw new UnsupportedFields(["messages (only text content)"], endpoint);
    }
    messages.push({ role: message.role, content: text });
  }
  const request = {
    model: body.model,
    messages,
    max_tokens: body.max_tokens,
    ...(body.temperature == null ? {} : { temperature: body.temperature }),
    ...(body.top_p == null ? {} : { top_p: body.top_p }),
    ...(body.stop_sequences == null ? {} : { stop: body.stop_sequences }),
  } as ChatRequest;
  return { request, dropped };
}

function choiceText(result: ChatResult): { text: string; finish: string } {
  const choice = result.choices[0];
  const content = choice?.message.content;
  return { text: typeof content === "string" ? content : "", finish: choice?.finish_reason ?? ChatFinishReason.Stop };
}

export function responsesResultOf(result: ChatResult, request: ResponsesRequest, now: number): ResponsesResult {
  const { text, finish } = choiceText(result);
  const usage = result.usage;
  const incomplete = finish === ChatFinishReason.Length || finish === ChatFinishReason.ContentFilter;
  return {
    id: result.id,
    object: "response",
    created_at: result.created,
    completed_at: now,
    status: incomplete ? "incomplete" : "completed",
    incomplete_details: incomplete ? { reason: finish === ChatFinishReason.Length ? "max_output_tokens" : "content_filter" } : null,
    error: null,
    model: result.model,
    instructions: null,
    metadata: {},
    output: [{ type: "message", id: `msg-${result.id}`, role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations: [] }] }],
    output_text: text,
    parallel_tool_calls: false,
    tool_choice: "auto",
    tools: [],
    temperature: request.temperature ?? null,
    top_p: request.top_p ?? null,
    frequency_penalty: null,
    presence_penalty: null,
    max_output_tokens: request.max_output_tokens ?? null,
    ...(usage === undefined
      ? {}
      : {
          usage: {
            input_tokens: usage.prompt_tokens,
            input_tokens_details: { cached_tokens: usage.prompt_tokens_details?.cached_tokens ?? 0 },
            output_tokens: usage.completion_tokens,
            output_tokens_details: { reasoning_tokens: usage.completion_tokens_details?.reasoning_tokens ?? 0 },
            total_tokens: usage.total_tokens,
          },
        }),
  } as unknown as ResponsesResult;
}

export function messagesResultOf(result: ChatResult): MessagesResult {
  const { text, finish } = choiceText(result);
  const usage = result.usage;
  return {
    id: result.id,
    type: "message",
    role: "assistant",
    model: result.model,
    container: null,
    content: [{ type: "text", text, citations: null }],
    stop_details: { type: "refusal", category: null, explanation: null },
    stop_reason: finish === ChatFinishReason.Length ? "max_tokens" : finish === ChatFinishReason.ContentFilter ? "refusal" : "end_turn",
    stop_sequence: null,
    usage: {
      cache_creation: null,
      cache_creation_input_tokens: usage?.prompt_tokens_details?.cache_write_tokens ?? 0,
      cache_read_input_tokens: usage?.prompt_tokens_details?.cached_tokens ?? 0,
      inference_geo: null,
      input_tokens: usage?.prompt_tokens ?? 0,
      output_tokens: usage?.completion_tokens ?? 0,
      output_tokens_details: { thinking_tokens: usage?.completion_tokens_details?.reasoning_tokens ?? 0 },
      server_tool_use: null,
      service_tier: null,
      ...(usage?.cost == null ? {} : { cost: usage.cost }),
    },
  } as unknown as MessagesResult;
}

// -- /models -----------------------------------------------------------------------------------------------------------------------

/** The card id an offering is listed under (`vendor/slug`), else its address. */
export function modelIdOf(offering: ModelOffering): string {
  return offering.labModel?.id ?? offering.address;
}

function pricingOf(offering: ModelOffering): Record<string, string> {
  const priced = offering.pricing as Record<string, unknown> | null;
  const price = (key: string): string => (typeof priced?.[key] === "string" ? (priced[key] as string) : "0");
  const out: Record<string, string> = { prompt: price("prompt"), completion: price("completion") };
  for (const [wire, key] of [
    ["input_cache_read", "inputCacheRead"],
    ["input_cache_write", "inputCacheWrite"],
    ["internal_reasoning", "internalReasoning"],
  ] as const) {
    if (typeof priced?.[key] === "string") {
      out[wire] = priced[key] as string;
    }
  }
  return out;
}

function modalitiesOf(offering: ModelOffering): { input: string[]; output: string[] } {
  const caps = offering.capabilities;
  return { input: [...caps.input.modalities].map(String), output: [...caps.output.modalities].map(String) };
}

/** An offering as the spec's `Model`. */
export function modelOf(offering: ModelOffering, created = 0): Record<string, unknown> {
  const id = modelIdOf(offering);
  const caps = offering.capabilities;
  const { input, output } = modalitiesOf(offering);
  return {
    id,
    canonical_slug: id,
    name: offering.name ?? offering.labModel?.name ?? id,
    created,
    ...(offering.labModel?.description == null ? {} : { description: offering.labModel.description }),
    context_length: caps.input.maxTokens,
    architecture: { input_modalities: input, output_modalities: output, modality: `${input.join("+")}->${output.join("+")}` },
    default_parameters: null,
    endpoints: [offering.address],
    links: { details: `/api/v1/models/${id}/endpoints` },
    per_request_limits: null,
    pricing: pricingOf(offering),
    supported_parameters: [...caps.input.parameters].map(String),
    supported_voices: null,
    top_provider: { context_length: caps.input.maxTokens, is_moderated: offering.labModel?.isModerated ?? false, max_completion_tokens: caps.output.maxTokens ?? null },
  };
}

/** The offerings of one card as the spec's `ListEndpointsResponse`. */
export function endpointsOf(id: string, offerings: readonly ModelOffering[], created = 0): Record<string, unknown> {
  const first = offerings[0]!;
  const { input, output } = modalitiesOf(first);
  return {
    id,
    name: first.name ?? first.labModel?.name ?? id,
    created,
    description: first.labModel?.description ?? "",
    architecture: { input_modalities: input, output_modalities: output, modality: `${input.join("+")}->${output.join("+")}`, instruct_type: first.labModel?.instructType ?? null, tokenizer: first.labModel?.tokenizer ?? "Other" },
    endpoints: offerings.map((offering) => ({
      name: `${offering.providerId} | ${id}`,
      model_id: id,
      model_name: offering.name ?? id,
      provider_name: offering.providerId,
      tag: offering.providerId,
      context_length: offering.capabilities.input.maxTokens,
      max_completion_tokens: offering.capabilities.output.maxTokens ?? null,
      max_prompt_tokens: null,
      pricing: pricingOf(offering),
      quantization: null,
      service_tier: null,
      supported_parameters: [...offering.capabilities.input.parameters].map(String),
      supports_implicit_caching: false,
      supports_diarization: false,
      supports_tool_choice: { auto: true, function: true, none: true, required: true },
      native_tools: {},
      latency_last_30m: null,
      throughput_last_30m: null,
      uptime_last_1d: null,
      uptime_last_30m: null,
      uptime_last_5m: null,
    })),
  };
}

/** The media kinds that have a `GET <kind>/models` list in the spec's own shape. */
export type MediaModelsKind = typeof ModelApiKind.Image | typeof ModelApiKind.Video | typeof ModelApiKind.Speech | typeof ModelApiKind.Transcription;

/**
 * An offering as an item of the image, video, speech or transcription model list, or null when it does not produce that kind: image,
 * video and speech by the output modality (speech is `audio`), transcription by taking audio in and giving text out. The catalogue holds
 * no per-kind parameters, so the supported parameters are empty and the fields it lacks are null (the spec allows it).
 */
export function kindModelOf(kind: MediaModelsKind, offering: ModelOffering, created = 0): Record<string, unknown> | null {
  const { input, output } = modalitiesOf(offering);
  const id = modelIdOf(offering);
  const name = offering.name ?? offering.labModel?.name ?? id;
  const description = offering.labModel?.description ?? "";
  switch (kind) {
    case ModelApiKind.Image:
      return output.includes("image")
        ? { id, name, created, description, endpoints: `/api/v1/models/${id}/endpoints`, architecture: { input_modalities: input, output_modalities: output }, supported_parameters: {}, supports_streaming: false }
        : null;
    case ModelApiKind.Video:
      return output.includes("video")
        ? {
            id,
            canonical_slug: id,
            name,
            created,
            description,
            allowed_passthrough_parameters: [],
            creativity: null,
            generate_audio: null,
            required_input_modalities: ["text"],
            seed: null,
            supported_aspect_ratios: null,
            supported_durations: null,
            supported_frame_images: null,
            supported_qualities: null,
            supported_resolutions: null,
            supported_sizes: null,
            supported_tasks: null,
            upscale_factor: null,
          }
        : null;
    case ModelApiKind.Speech:
      return output.includes("audio")
        ? {
            id,
            name,
            created,
            description,
            input_modalities: [{ type: "text" }],
            output_modalities: [{ type: "speech", supported_parameters: {} }],
            endpoints: [{ provider_name: offering.providerId, provider_slug: offering.providerId, input_modalities: [{ type: "text" }], output_modalities: [{ type: "speech", supported_parameters: {} }] }],
          }
        : null;
    default:
      return input.includes("audio") && output.includes("text")
        ? {
            id,
            name,
            created,
            description,
            input_modalities: [{ type: "audio" }],
            output_modalities: [{ type: "text", supported_parameters: {} }],
            endpoints: [{ provider_name: offering.providerId, provider_slug: offering.providerId, input_modalities: [{ type: "audio" }], output_modalities: [{ type: "text", supported_parameters: {} }] }],
          }
        : null;
  }
}
