import { describe, expect, test } from "bun:test";

import { chunkText } from "@agent-harness/core/Chunking";
import { embeddingInputsOf } from "@agent-harness/core/EmbeddingInputs";
import { toChatRequest } from "@agent-harness/core/converters/Chat";
import { checkChat, unsupportedEmbedding } from "@agent-harness/core/Execution";
import { isAiCallError } from "@agent-harness/core/generation/Result";
import { AiResolvedEmbeddingSettingsSchema, AiResolvedTextSettingsSchema } from "@agent-harness/core/generation/Settings";
import { AiMessageSchema, AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import { AiModalityLimitsSchema, textInEmbeddingOut, textInTextOut, textLimits } from "@agent-harness/core/models/Capabilities";
import {
  AiLabModelSchema,
  AiModelSettingsSchema,
  AiProviderModelSchema,
  AiProviderSchema,
  AiResolutionError,
  InMemoryCatalogue,
  isResolvedModel,
  modelSettingsOf,
  resolve,
  resolveAddress,
} from "@agent-harness/core/models/Catalogue";
import { parseModelFiles } from "@agent-harness/core/models/File";

// The text modality's second limit: the standard's `max_prompt_length` in characters (`input.limits.text.maxChars`).

const user = (...content: Record<string, unknown>[]) => AiMessageSchema.parse({ id: "m1", role: AiRole.USER, content });

describe("chunkText takes a character cap", () => {
  const prose = Array.from({ length: 400 }, (_, index) => `Sentence number ${index} says something short.`).join(" ");

  test("no chunk is longer than the cap, and every character still lands in a chunk", () => {
    const { chunks } = chunkText(prose, { windowTokens: 100_000, maxChars: 500, overlapTokens: 0 });
    expect(chunks.length).toBeGreaterThan(prose.length / 500);
    for (const chunk of chunks) {
      expect(chunk.text.length).toBeLessThanOrEqual(500);
      expect(prose.slice(chunk.start, chunk.end)).toBe(chunk.text);
    }
    expect(chunks.map((chunk) => chunk.text).join("")).toBe(prose);
  });

  test("with overlap the cap still holds", () => {
    const { chunks } = chunkText(prose, { windowTokens: 100_000, maxChars: 500, overlapTokens: 40 });
    expect(Math.max(...chunks.map((chunk) => chunk.text.length))).toBeLessThanOrEqual(500);
  });

  test("a run with no boundary is cut hard to the cap", () => {
    const blob = "ab".repeat(3000);
    const { chunks, hardSplits } = chunkText(blob, { windowTokens: 100_000, maxChars: 1000, overlapTokens: 0 });
    expect(hardSplits).toBeGreaterThan(0);
    expect(chunks.every((chunk) => chunk.text.length <= 1000)).toBe(true);
    expect(chunks.map((chunk) => chunk.text).join("")).toBe(blob);
  });

  test("without a cap the chunks are what the window gives, and a cap that is not a positive number is refused", () => {
    expect(chunkText(prose, { windowTokens: 100_000 }).chunks.length).toBe(1);
    expect(() => chunkText(prose, { windowTokens: 100, maxChars: 0 })).toThrow(RangeError);
  });

  test("embeddingInputsOf applies the model's cap to every text part", () => {
    const model = textInEmbeddingOut({ inputTokens: 100_000, dimensions: [8], limits: { text: { maxChars: 300 } } });
    const { inputs } = embeddingInputsOf(aiMessageFromText(AiRole.USER, prose), model);
    expect(inputs.length).toBeGreaterThan(1);
    expect(inputs.every((one) => typeof one.input === "string" && one.input.length <= 300)).toBe(true);
    const free = textInEmbeddingOut({ inputTokens: 100_000, dimensions: [8] });
    expect(embeddingInputsOf(aiMessageFromText(AiRole.USER, prose), free).inputs.length).toBe(1);
  });
});

describe("the gate refuses a text over the limit before the call", () => {
  const embedder = textInEmbeddingOut({ inputTokens: 100_000, dimensions: [8], inputsPerCall: 4, limits: { text: { maxChars: 100 } } });
  const embedContext = (...texts: string[]) => ({
    inputs: texts.map((text) => ({ kind: "text" as const, text })),
    settings: AiResolvedEmbeddingSettingsSchema.parse({ modelId: "e" }),
  });

  test("one text over the limit is refused, naming it, in the family of the other limit refusals", () => {
    const refusal = unsupportedEmbedding(embedder, embedContext("short", "x".repeat(101)));
    expect(refusal?.code).toBe("unsupported_setting");
    expect(refusal?.message).toContain("text 101 characters (at most 100)");
  });

  test("a text at the limit goes, and so does any text of a model with no limit", () => {
    expect(unsupportedEmbedding(embedder, embedContext("x".repeat(100)))).toBeNull();
    const free = textInEmbeddingOut({ inputTokens: 100_000, dimensions: [8] });
    expect(unsupportedEmbedding(free, embedContext("x".repeat(100_000)))).toBeNull();
  });

  test("a chat model's limit is checked on its messages too", () => {
    const chat = textInTextOut({ contextTokens: 10_000, outputTokens: 100, limits: { text: { maxChars: 50 } } });
    const request = (text: string) => {
      const built = toChatRequest({ messages: [user({ kind: "text", text })], settings: AiResolvedTextSettingsSchema.parse({ modelId: "m", maxOutputTokens: 100 }) });
      if (!built.ok) throw new Error(built.error.message);
      return built.value;
    };
    const refused = checkChat(chat, request("y".repeat(51)));
    expect(isAiCallError(refused) && refused.message).toContain("text 51 characters (at most 50)");
    expect(isAiCallError(checkChat(chat, request("y".repeat(50))))).toBe(false);
  });

  test("textLimits reads both of the text modality's limits", () => {
    expect(textLimits(embedder)).toEqual({ maxContextLength: 100_000, maxChars: 100 });
    expect(textLimits(textInEmbeddingOut({ inputTokens: 5, dimensions: [8] }))).toEqual({ maxContextLength: 5 });
  });
});

describe("the limit is partial, strict and narrow-only like the others", () => {
  test("the schema takes a positive count and nothing else", () => {
    expect(AiModalityLimitsSchema.parse({ text: { maxChars: 10 } }).text?.maxChars).toBe(10);
    expect(() => AiModalityLimitsSchema.parse({ text: { maxChars: 0 } })).toThrow();
    expect(() => AiModalityLimitsSchema.parse({ text: { maxWords: 3 } })).toThrow();
  });

  const provider = AiProviderSchema.parse({ id: "p", protocol: "fake" });
  const card = AiLabModelSchema.parse({
    id: "lab/m",
    labId: "lab",
    name: "M",
    settings: modelSettingsOf(textInEmbeddingOut({ inputTokens: 1000, dimensions: [8], limits: { text: { maxChars: 100 } } })),
  });
  const offered = (maxChars: number) =>
    AiProviderModelSchema.parse({
      providerId: "p",
      id: "m",
      labModelId: "lab/m",
      settings: AiModelSettingsSchema.parse({ input: { limits: { text: { maxChars } } } }),
    });

  test("a provider may lower it and may not raise it", () => {
    expect(resolve(provider, offered(60), card).capabilities.input.limits.text?.maxChars).toBe(60);
    expect(() => resolve(provider, offered(200), card)).toThrow(AiResolutionError);
    expect(() => resolve(provider, offered(200), card)).toThrow(/limits\.text\.maxChars/);
  });
});

describe("a discovered provider is supplied what its API does not declare", () => {
  const providers = `providers:
  - id: gpu
    protocol: ollama
    connection: { base_url: "http://gpu:11434" }
    model_source: discovered
    model_defaults:
      context_length: 32768
      max_completion_tokens: 4096
      supported_parameters: [max_tokens, tools]
      overrides: { defaults: { max_output_tokens: 2048 } }
`;
  const files = parseModelFiles({ text: "labs: []", source: "labs.yaml" }, { text: providers, source: "providers.yaml" });
  // what the server lists: the model's name and what it can see, and nothing about its window or ceiling
  const listed = AiProviderModelSchema.parse({
    providerId: "gpu",
    id: "qwen:9b",
    settings: AiModelSettingsSchema.parse({ input: { modalities: new Set(["text"]) }, output: { modalities: new Set(["text"]) } }),
  });

  test("the model the server lists resolves with the provider row's model_defaults beneath it", async () => {
    const catalogue = new InMemoryCatalogue({
      providers: files.providers,
      discoverers: { gpu: async () => [listed] },
    });
    const resolved = await resolveAddress(catalogue, "gpu:qwen:9b");
    expect(isResolvedModel(resolved)).toBe(true);
    if (isResolvedModel(resolved)) {
      expect(resolved.capabilities.input.maxTokens).toBe(32768);
      expect(resolved.capabilities.output.maxTokens).toBe(4096);
      expect([...resolved.capabilities.input.parameters].sort()).toEqual(["max_tokens", "tools"]);
      expect(resolved.defaults.maxOutputTokens).toBe(2048);
    }
  });

  test("without the defaults the same listing does not resolve: that is what the row supplies", async () => {
    const bare = AiProviderSchema.parse({ id: "gpu", protocol: "ollama", modelSource: "discovered" });
    const catalogue = new InMemoryCatalogue({ providers: [bare], discoverers: { gpu: async () => [listed] } });
    const resolved = await resolveAddress(catalogue, "gpu:qwen:9b");
    expect(isResolvedModel(resolved) ? null : resolved.code).toBe("unresolvable_settings");
  });
});
