import { refused } from "@agent-harness/core/bindings/ollama/Chat";
import { chatEvents, chatTurn } from "@agent-harness/core/ChatCall";
import { toChatRequest } from "@agent-harness/core/converters/Chat";
import type { ChatInput } from "@agent-harness/core/converters/Chat";
import type { ChatRequest } from "@agent-harness/core/converters/Converter";
import { OLLAMA_CONVERTER_ID, createOllamaConverter } from "@agent-harness/core/converters/ollama";
import type { OllamaFactsOf } from "@agent-harness/core/converters/ollama";
import { requestError } from "@agent-harness/core/bindings/Errors";
import type { AiCallError } from "@agent-harness/core/Errors";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import type { ChatRoute, EmbedRequest, IAiBinding } from "@agent-harness/core/Execution";
import { isAiCallError } from "@agent-harness/core/generation/Result";
import type { AiTurn } from "@agent-harness/core/generation/Result";
import { AiResolvedEmbeddingSettingsSchema, AiResolvedTextSettingsSchema } from "@agent-harness/core/generation/Settings";
import type { AiStreamEvent } from "@agent-harness/core/generation/Streaming";
import { AiMessageSchema, AiRole } from "@agent-harness/core/Messages";
import { AiProviderSchema } from "@agent-harness/core/models/Catalogue";
import type { AiResolvedModel } from "@agent-harness/core/models/Catalogue";
import { adapterFor } from "@agent-harness/core/reasoning/Registry";
import { replayableRequest } from "@agent-harness/core/reasoning/Replay";
import { AiToolSchema } from "@agent-harness/core/ToolDefinition";

type Part = Record<string, unknown>;

export function text(value: string): Part {
  return { kind: "text", text: value };
}

export function userMessage(...content: Part[]): Record<string, unknown> {
  return { role: AiRole.USER, content };
}

/** The input of one text call to `modelId` (the stored messages, the system message, the tools and the settings), with settings overridden by `settings`. */
export function textContext(
  options: {
    readonly modelId?: string;
    readonly messages?: readonly Record<string, unknown>[];
    readonly system?: string;
    readonly tools?: readonly Record<string, unknown>[];
    readonly settings?: Record<string, unknown>;
  } = {},
): ChatInput {
  return {
    system: options.system === undefined ? null : AiMessageSchema.parse({ role: AiRole.SYSTEM, content: [text(options.system)] }),
    messages: (options.messages ?? [userMessage(text("hello"))]).map((message) => AiMessageSchema.parse(message)),
    tools: (options.tools ?? []).map((tool) => AiToolSchema.parse(tool)),
    settings: AiResolvedTextSettingsSchema.parse({
      kind: "text",
      modelId: options.modelId ?? "eu.anthropic.claude-sonnet-4-5-20250929-v1:0",
      maxOutputTokens: 4096,
      ...options.settings,
    }),
  };
}

export function embeddingContext(modelId: string, inputs: readonly string[], settings: Record<string, unknown> = {}): EmbedRequest {
  return {
    settings: AiResolvedEmbeddingSettingsSchema.parse({ kind: "embedding", modelId, ...settings }),
    inputs: inputs.map((value) => ({ kind: "text" as const, text: value })),
  };
}

export const WEATHER_TOOL = {
  name: "weather",
  description: "weather in a city",
  inputSchema: { type: "object", properties: { city: { type: "string" } } },
};

// -- calling a chat binding the way the client does ---------------------------------------------------------------

/** The route of a call to `protocol`'s binding for the input's model (a binding reads only the model and the policy). */
export function routeFor(input: { readonly settings: { readonly modelId: string } }, protocol: string): ChatRoute {
  return {
    model: { provider: protocol, id: input.settings.modelId },
    provider: AiProviderSchema.parse({ id: "test", protocol }),
    resolved: {} as AiResolvedModel,
    requireParameters: false,
  };
}

/** One call over a chat binding, answered as a turn: the client's mapping (`ChatCall.ts`), nothing else. */
export async function chatGenerate(binding: IAiBinding, input: ChatInput, protocol: string, signal?: AbortSignal): Promise<AiTurn | AiCallError> {
  const request = toChatRequest(input);
  if (!request.ok) {
    return requestError(request.error.code ?? AiErrorCode.UnsupportedContent, request.error.message);
  }
  return chatTurn(binding, request.value, routeFor(input, protocol), signal === undefined ? {} : { signal });
}

/** The same call in pieces: the deltas, then the terminal value. */
export async function* chatStream(binding: IAiBinding, input: ChatInput, protocol: string, signal?: AbortSignal): AsyncGenerator<AiStreamEvent> {
  const request = toChatRequest(input, { stream: true });
  if (!request.ok) {
    yield requestError(request.error.code ?? AiErrorCode.UnsupportedContent, request.error.message);
    return;
  }
  yield* chatEvents(binding, request.value, routeFor(input, protocol), signal === undefined ? {} : { signal });
}

/** The Ollama `/api/chat` body of an input: `toChatRequest`, the client's replay rule, then the converter. */
export function ollamaChatRequest(
  input: ChatInput,
  options: { readonly stream: boolean; readonly contextTokens: number; readonly factsOf?: OllamaFactsOf },
): Record<string, unknown> | AiCallError {
  const chat = toChatRequest(input, { stream: options.stream });
  if (!chat.ok) {
    return refused(chat.error);
  }
  const replay = replayableRequest(chat.value, adapterFor({ modelId: input.settings.modelId, protocol: OLLAMA_CONVERTER_ID }));
  if (isAiCallError(replay)) {
    return replay;
  }
  const converter = createOllamaConverter({ contextTokens: options.contextTokens, ...(options.factsOf === undefined ? {} : { factsOf: options.factsOf }) });
  const converted = converter.toProviderRequest(
    { ...replay, stream: options.stream },
    { model: { provider: OLLAMA_CONVERTER_ID, id: input.settings.modelId }, policy: { requireParameters: false }, media: new Map(), ids: { next: (prefix) => prefix } },
  );
  return converted.ok ? (converted.value.body as Record<string, unknown>) : refused(converted.error);
}

/** The chat request of an input, as the client builds it; a conversion refusal is a test failure. */
export function chatRequestOf(input: ChatInput, options: { readonly stream?: boolean } = {}): ChatRequest {
  const built = toChatRequest(input, options);
  if (!built.ok) {
    throw new Error(`${built.error.field}: ${built.error.message}`);
  }
  return built.value;
}
