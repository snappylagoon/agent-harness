import { definePlugin } from "@agent-harness/kernel";
import { z } from "zod";

import { BINDING_SHAPE_CHAT } from "@agent-harness/core/Execution";
import {
  type ChatRoute,
  type EmbedRequest,
  type IAiBinding,
  type AiCallError,
  AiStopReason,
  AiTurnSchema,
  type AiTurn,
  AiRole,
  textInTextOut,
  AiErrorCode,
  type ChatRequest,
  type ChatResult,
} from "@agent-harness/core";
import type { ChatStreamItem } from "@agent-harness/core/Execution";
import { AiCallErrorKind } from "@agent-harness/core/Errors";
import { aiCallError } from "@agent-harness/core/generation/Result";
import { AiFileMedium } from "@agent-harness/core/Media";
import { AiProviderModelSchema, AiProviderSchema, modelSettingsOf } from "@agent-harness/core/models/Catalogue";
import { multimodalInEmbeddingOut, multimodalInTextOut, textInEmbeddingOut } from "@agent-harness/core/models/Capabilities";
import { modelAddress, modelEntry } from "@agent-harness/plugin-models/Entry";
import { bindingEntry } from "./Entry";
import { scriptedChatChunks, scriptedChatResult, textOfRequest } from "./ScriptedChat";
import type { ScriptedChatAnswer } from "./ScriptedChat";

export const ScriptedToolCallSchema = z.strictObject({
  name: z.string().min(1),
  input: z.record(z.string(), z.unknown()).default(() => ({})),
  id: z.string().min(1).optional(),
});

export const ScriptedReplySchema = z.union([
  z.string(),
  z.strictObject({
    text: z.string().optional(),
    tools: z.array(ScriptedToolCallSchema).default(() => []),
    usage: z.strictObject({ input: z.number().int().min(0), output: z.number().int().min(0) }).optional(),
    delayMs: z.number().int().min(0).optional(),
  }),
]);
export type ScriptedReply = z.input<typeof ScriptedReplySchema>;

export function messageIdsOf(request: ChatRequest): string[] {
  return [...textOfRequest(request).matchAll(/^\[([^\]\n]+)\] (?:user|assistant|system|tool):/gm)].map((found) => found[1] as string);
}

export function factIdsOf(request: ChatRequest): string[] {
  return [...textOfRequest(request).matchAll(/^\{"id":"([^"]+)"/gm)].map((found) => found[1] as string);
}

function filled(text: string, request: ChatRequest): string {
  if (!text.includes("$MESSAGE_ID") && !text.includes("$FACT_ID")) {
    return text;
  }
  const ids = messageIdsOf(request);
  const facts = factIdsOf(request);
  return text
    .replaceAll("$MESSAGE_IDS", JSON.stringify(ids))
    .replaceAll("$MESSAGE_ID", ids[0] ?? "no-message")
    .replaceAll("$FACT_IDS", JSON.stringify(facts))
    .replaceAll("$FACT_ID", facts[0] ?? "no-fact");
}

function chatChunksOf(result: ChatResult): ChatStreamItem[] {
  const message = (result.choices[0]?.message ?? {}) as { content?: string | null; tool_calls?: { id: string; function: { name: string; arguments: string } }[] };
  const usage = result.usage;
  return scriptedChatChunks({
    ...(typeof message.content === "string" ? { text: message.content } : {}),
    tools: (message.tool_calls ?? []).map((call) => ({ id: call.id, name: call.function.name, input: JSON.parse(call.function.arguments) as Record<string, unknown> })),
    ...(usage === undefined ? {} : { usage: { input: usage.prompt_tokens, output: usage.completion_tokens } }),
    model: result.model,
  });
}

export class ScriptedBinding implements IAiBinding {
  readonly shape = BINDING_SHAPE_CHAT;

  readonly requests: ChatRequest[] = [];

  private next = 0;

  private calls = 0;

  private readonly replies: readonly z.output<typeof ScriptedReplySchema>[];

  constructor(
    replies: readonly ScriptedReply[],
    private readonly cycle: boolean = true,
  ) {
    this.replies = replies.map((reply) => ScriptedReplySchema.parse(reply));
  }

  private delay = 0;

  private reply(request: ChatRequest): ChatResult {
    this.requests.push(request);
    const at = this.cycle ? this.next % this.replies.length : Math.min(this.next, this.replies.length - 1);
    const scripted = this.replies[at]!;
    this.next += 1;
    this.delay = typeof scripted === "string" ? 0 : (scripted.delayMs ?? 0);
    const answer: ScriptedChatAnswer =
      typeof scripted === "string"
        ? { text: filled(scripted, request) }
        : {
            ...(scripted.text === undefined ? {} : { text: filled(scripted.text, request) }),
            tools: scripted.tools.map((call) => ({ id: call.id ?? `call-${(this.calls += 1)}`, name: call.name, input: call.input })),
            ...(scripted.usage === undefined ? {} : { usage: scripted.usage }),
          };
    return scriptedChatResult(answer);
  }

  async generate(request: ChatRequest, _route?: ChatRoute, _signal?: AbortSignal): Promise<ChatResult> {
    const result = this.reply(request);
    await this.wait();
    return result;
  }

  private async wait(): Promise<void> {
    if (this.delay > 0) await new Promise((resolve) => setTimeout(resolve, this.delay));
  }

  async *stream(request: ChatRequest, _route?: ChatRoute, _signal?: AbortSignal): AsyncGenerator<ChatStreamItem> {
    const result = this.reply(request);
    await this.wait();
    yield* chatChunksOf(result);
  }
}

export const FAKE_EMBEDDING_DIMENSIONS = 1024;

function wordsOf(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function bucketOf(word: string, dimensions: number = FAKE_EMBEDDING_DIMENSIONS): number {
  let hash = 0x811c9dc5;
  for (const char of word) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % dimensions;
}

export function embeddingBucketOf(word: string, dimensions: number = FAKE_EMBEDDING_DIMENSIONS): number {
  return bucketOf(word.toLowerCase(), dimensions);
}

export function hashEmbedding(text: string, dimensions: number = FAKE_EMBEDDING_DIMENSIONS): number[] {
  const vector = new Array<number>(dimensions).fill(0);
  for (const word of wordsOf(text)) {
    const bucket = bucketOf(word, dimensions);
    vector[bucket] = (vector[bucket] ?? 0) + 1;
  }
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  return norm === 0 ? vector : vector.map((value) => value / norm);
}

export function bytesEmbedding(data: Uint8Array, dimensions: number = FAKE_EMBEDDING_DIMENSIONS): number[] {
  const vector = new Array<number>(dimensions).fill(0);
  for (let seed = 0; seed < 4; seed += 1) {
    let hash = (0x811c9dc5 + seed * 0x9e3779b1) >>> 0;
    for (const byte of data) {
      hash ^= byte;
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    const bucket = hash % dimensions;
    vector[bucket] = (vector[bucket] ?? 0) + 1;
  }
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  return vector.map((value) => value / norm);
}


export class HashEmbeddingBinding implements IAiBinding {
  readonly shape = BINDING_SHAPE_CHAT;

  constructor(readonly dimensions: number = FAKE_EMBEDDING_DIMENSIONS) {}

  readonly embedded: string[] = [];

  calls = 0;

  failing = false;

  failOn: string | null = null;

  readonly files: number[] = [];

  async embed(request: EmbedRequest, _signal?: AbortSignal): Promise<AiTurn | AiCallError> {
    this.calls += 1;
    if (this.failing) {
      return aiCallError({ kind: AiCallErrorKind.Transport, code: AiErrorCode.FakeDown, message: "the fake embedding model is down", retryable: true });
    }
    const parts = request.inputs;
    const texts = parts.map((part) => (part.kind === "text" ? part.text : ""));
    if (this.failOn !== null && texts.some((text) => text.includes(this.failOn as string))) {
      return aiCallError({ kind: AiCallErrorKind.Transport, code: AiErrorCode.FakeDown, message: "the fake embedding model failed on an input", retryable: true });
    }
    this.embedded.push(...texts);
    const sizes = parts.flatMap((part) => (part.kind === "file" && part.source.kind === "bytes" ? [part.source.data.length] : []));
    this.files.push(...sizes);
    return AiTurnSchema.parse({
      message: {
        id: null,
        role: AiRole.ASSISTANT,
        content: parts.map((part, index) => ({
          kind: "embedding",
          vector: part.kind === "file" && part.source.kind === "bytes" ? bytesEmbedding(part.source.data, this.dimensions) : hashEmbedding(texts[index] ?? "", this.dimensions),
        })),
      },
      stopReason: AiStopReason.EndTurn,
      usage: { inputTokens: texts.reduce((sum, text) => sum + wordsOf(text).length, 0) + sizes.length, outputTokens: 0 },
    });
  }

  async *stream(_request: ChatRequest, _route: ChatRoute, _signal?: AbortSignal): AsyncGenerator<ChatStreamItem> {
    yield aiCallError({ kind: AiCallErrorKind.Request, code: AiErrorCode.UnsupportedKind, message: "the fake embedding model serves no chat", retryable: false });
  }
}

export class FakeBinding implements IAiBinding {
  readonly shape = BINDING_SHAPE_CHAT;

  readonly embedding = new HashEmbeddingBinding();

  readonly narrow: HashEmbeddingBinding;

  narrowModelId: string | null = null;

  get requests(): ChatRequest[] {
    return this.scripted.requests;
  }

  constructor(
    readonly scripted: ScriptedBinding,
    narrowDimensions: number = 256,
  ) {
    this.narrow = new HashEmbeddingBinding(narrowDimensions);
  }

  generate(request: ChatRequest, route: ChatRoute, signal?: AbortSignal): Promise<ChatResult> {
    return this.scripted.generate(request, route, signal);
  }

  stream(request: ChatRequest, route: ChatRoute, signal?: AbortSignal): AsyncGenerator<ChatStreamItem> {
    return this.scripted.stream(request, route, signal);
  }

  embed(request: EmbedRequest, signal?: AbortSignal): Promise<AiTurn | AiCallError> {
    const narrow = this.narrowModelId !== null && request.settings.modelId === this.narrowModelId;
    return (narrow ? this.narrow : this.embedding).embed(request, signal);
  }
}

export const FakeOptionsSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/).default("fake"),
  model: z.string().min(1).default("scripted"),
  replies: z.array(ScriptedReplySchema).min(1).default(["fake answer"]),
  cycle: z.boolean().default(true),
  contextTokens: z.number().int().min(1).default(100_000),
  outputTokens: z.number().int().min(1).default(4000),
  scriptedMedia: z.array(z.enum(["image", "audio", "video"])).default([]),
  embedModel: z.string().min(1).optional(),
  multimodalEmbedModel: z.string().min(1).optional(),
  narrowEmbedModel: z.string().min(1).optional(),
  narrowEmbedDimensions: z.number().int().min(2).default(256),
  embedInputTokens: z.number().int().min(1).default(8000),
  embedInputsPerCall: z.number().int().min(1).default(64),
});
export type FakeOptions = z.input<typeof FakeOptionsSchema>;

export default definePlugin<FakeOptions>({
  name: "provider-fake",
  inject: ["providers", "models"],
  capabilities: [],
  apply(ctx, raw) {
    const options = FakeOptionsSchema.parse(raw);
    const provider = AiProviderSchema.parse({ id: options.id, protocol: "fake" });
    const binding = new FakeBinding(new ScriptedBinding(options.replies, options.cycle), options.narrowEmbedDimensions);
    const model = AiProviderModelSchema.parse({
      providerId: options.id,
      id: options.model,
      settings: modelSettingsOf(
        options.scriptedMedia.length === 0
          ? textInTextOut({ contextTokens: options.contextTokens, outputTokens: options.outputTokens })
          : multimodalInTextOut({
              contextTokens: options.contextTokens,
              outputTokens: options.outputTokens,
              modalities: options.scriptedMedia as AiFileMedium[],
            }),
      ),
    });
    ctx.providers.register(options.id, bindingEntry(provider, () => binding, "scripted fake"), ctx);
    ctx.models.register(modelAddress(model), modelEntry(model), ctx);
    if (options.embedModel !== undefined) {
      const embedder = AiProviderModelSchema.parse({
        providerId: options.id,
        id: options.embedModel,
        settings: modelSettingsOf(
          textInEmbeddingOut({
            inputTokens: options.embedInputTokens,
            dimensions: [FAKE_EMBEDDING_DIMENSIONS],
            purposes: true,
            inputsPerCall: options.embedInputsPerCall,
          }),
        ),
      });
      ctx.models.register(modelAddress(embedder), modelEntry(embedder), ctx);
    }
    if (options.narrowEmbedModel !== undefined) {
      const embedder = AiProviderModelSchema.parse({
        providerId: options.id,
        id: options.narrowEmbedModel,
        settings: modelSettingsOf(
          textInEmbeddingOut({
            inputTokens: options.embedInputTokens,
            dimensions: [options.narrowEmbedDimensions],
            purposes: true,
            inputsPerCall: options.embedInputsPerCall,
          }),
        ),
      });
      binding.narrowModelId = options.narrowEmbedModel;
      ctx.models.register(modelAddress(embedder), modelEntry(embedder), ctx);
    }
    if (options.multimodalEmbedModel !== undefined) {
      const embedder = AiProviderModelSchema.parse({
        providerId: options.id,
        id: options.multimodalEmbedModel,
        settings: modelSettingsOf(
          multimodalInEmbeddingOut({
            inputTokens: options.embedInputTokens,
            dimensions: [FAKE_EMBEDDING_DIMENSIONS],
            purposes: true,
            inputsPerCall: options.embedInputsPerCall,
            modalities: [AiFileMedium.Image],
          }),
        ),
      });
      ctx.models.register(modelAddress(embedder), modelEntry(embedder), ctx);
    }
  },
});
