import { describe, expect, test } from "bun:test";

import { chunkBudget, chunkText } from "@agent-harness/core/Chunking";
import { AiClient } from "@agent-harness/core/Client";
import { embeddingInputsOf } from "@agent-harness/core/EmbeddingInputs";
import type { AiCallError } from "@agent-harness/core/Errors";
import { BINDING_SHAPE_CHAT } from "@agent-harness/core/Execution";
import type { EmbedRequest, IAiBinding } from "@agent-harness/core/Execution";
import { AiTurnSchema, AiStopReason, isAiCallError } from "@agent-harness/core/generation/Result";
import type { AiTurn } from "@agent-harness/core/generation/Result";
import { AiResolvedEmbeddingSettingsSchema } from "@agent-harness/core/generation/Settings";
import { countingIds } from "@agent-harness/core/Ids";
import { AiFileMedium } from "@agent-harness/core/Media";
import { AiFileSchema, AiMessageSchema, AiRole } from "@agent-harness/core/Messages";
import { multimodalInEmbeddingOut, textInEmbeddingOut } from "@agent-harness/core/models/Capabilities";
import { AiProviderModelSchema, AiProviderSchema, InMemoryCatalogue, modelSettingsOf } from "@agent-harness/core/models/Catalogue";
import { roughTextTokens } from "@agent-harness/core/Tokens";
import { describeModel } from "@agent-harness/core/bindings/bedrock/Describe";
import * as bedrock from "@agent-harness/core/bindings/bedrock/Embeddings";
import { embedRequest } from "@agent-harness/core/bindings/ollama/Chat";

const PNG = [137, 80, 78, 71];
const png = (): Record<string, unknown> => ({
  kind: "file",
  mediaType: "image/png",
  source: { kind: "bytes", data: new Uint8Array(PNG) },
});
const user = (...content: Record<string, unknown>[]) => AiMessageSchema.parse({ id: "m1", role: AiRole.USER, content });

const TEXT_ONLY = textInEmbeddingOut({ inputTokens: 100, dimensions: [256] });
const WITH_IMAGES = multimodalInEmbeddingOut({ inputTokens: 100, dimensions: [256], modalities: [AiFileMedium.Image] });

// ── the chunker ───────────────────────────────────────────────────────────────

const PROSE = Array.from({ length: 40 }, (_, p) =>
  Array.from({ length: 6 }, (_, s) => `Sentence ${p}.${s} has some ordinary words in it.`).join(" "),
).join("\n\n");

describe("chunkText", () => {
  test("a short text is one chunk, an empty one none", () => {
    expect(chunkText("hello", { windowTokens: 100 }).chunks.map((c) => c.text)).toEqual(["hello"]);
    expect(chunkText("", { windowTokens: 100 }).chunks).toEqual([]);
  });

  test("every character lands in a chunk, chunks respect the budget, and they are slices of the source", () => {
    const { chunks, budgetTokens } = chunkText(PROSE, { windowTokens: 200, overlapTokens: 20 });
    expect(budgetTokens).toBe(chunkBudget(200));
    expect(chunks.length).toBeGreaterThan(5);
    const covered = new Uint8Array(PROSE.length);
    for (const chunk of chunks) {
      expect(PROSE.slice(chunk.start, chunk.end)).toBe(chunk.text);
      expect(roughTextTokens(chunk.text)).toBeLessThanOrEqual(budgetTokens);
      covered.fill(1, chunk.start, chunk.end);
    }
    expect(covered.every((c) => c === 1)).toBe(true);
    expect(chunks[0]!.start).toBe(0);
    expect(chunks.at(-1)!.end).toBe(PROSE.length);
  });

  test("it is deterministic", () => {
    expect(chunkText(PROSE, { windowTokens: 200 })).toEqual(chunkText(PROSE, { windowTokens: 200 }));
  });

  test("neighbours overlap by whole pieces within the overlap, and none when it is 0", () => {
    const withOverlap = chunkText(PROSE, { windowTokens: 200, overlapTokens: 100 }).chunks;
    for (let i = 1; i < withOverlap.length; i++) {
      const prev = withOverlap[i - 1]!;
      const cur = withOverlap[i]!;
      expect(cur.start).toBeLessThanOrEqual(prev.end);
      expect(cur.start).toBeGreaterThan(prev.start);
      expect(roughTextTokens(prev.text.slice(cur.start - prev.start))).toBeLessThanOrEqual(100);
    }
    expect(withOverlap.some((c, i) => i > 0 && c.start < withOverlap[i - 1]!.end)).toBe(true);
    const none = chunkText(PROSE, { windowTokens: 200, overlapTokens: 0 }).chunks;
    for (let i = 1; i < none.length; i++) {
      expect(none[i]!.start).toBe(none[i - 1]!.end);
    }
  });

  test("it prefers paragraph boundaries over sentence ones", () => {
    const paragraphs = ["alpha one. alpha two.", "beta one. beta two.", "gamma one. gamma two."].join("\n\n");
    const { chunks } = chunkText(paragraphs, { windowTokens: 8, safetyMargin: 0, overlapTokens: 0 });
    expect(chunks.map((c) => c.text)).toEqual(["alpha one. alpha two.\n\n", "beta one. beta two.\n\n", "gamma one. gamma two."]);
  });

  test("an unbreakable run longer than the window is cut hard, reported, and still covered", () => {
    const text = `before ${"x".repeat(2000)} after`;
    const { chunks, hardSplits } = chunkText(text, { windowTokens: 50, overlapTokens: 0 });
    expect(hardSplits).toBeGreaterThan(1);
    expect(chunks.some((c) => c.hard)).toBe(true);
    for (const chunk of chunks) {
      expect(roughTextTokens(chunk.text)).toBeLessThanOrEqual(chunkBudget(50));
    }
    expect(chunks.map((c) => c.text).join("")).toBe(text);
  });

  test("a hard cut never splits a surrogate pair", () => {
    const text = "\u{1F600}".repeat(300);
    const { chunks } = chunkText(text, { windowTokens: 40, overlapTokens: 0 });
    expect(chunks.map((c) => c.text).join("")).toBe(text);
    for (const chunk of chunks) {
      expect(chunk.text.length % 2).toBe(0);
    }
  });

  test("the window must be positive", () => {
    expect(() => chunkText("a", { windowTokens: 0 })).toThrow();
  });
});

// ── a message as inputs ───────────────────────────────────────────────────────

describe("embeddingInputsOf", () => {
  test("text parts become chunks with part and chunk indexes", () => {
    const { inputs, skipped } = embeddingInputsOf(user({ kind: "text", text: "short" }, { kind: "text", text: PROSE }), TEXT_ONLY);
    expect(skipped).toEqual([]);
    expect(inputs[0]).toMatchObject({ input: "short", partIndex: 0, chunkIndex: 0, chunkCount: 1 });
    const second = inputs.filter((i) => i.partIndex === 1);
    expect(second.length).toBeGreaterThan(1);
    expect(second.map((i) => i.chunkIndex)).toEqual(second.map((_, n) => n));
    expect(second.every((i) => i.chunkCount === second.length)).toBe(true);
  });

  test("an image is one input when the model lists the medium, a recorded skip when it does not", () => {
    const message = user({ kind: "text", text: "a cat" }, png());
    expect(embeddingInputsOf(message, WITH_IMAGES).inputs.map((i) => [i.partIndex, i.medium])).toEqual([
      [0, "text"],
      [1, "image"],
    ]);
    const without = embeddingInputsOf(message, TEXT_ONLY);
    expect(without.inputs).toHaveLength(1);
    expect(without.skipped).toEqual([{ partIndex: 1, kind: "file", reason: "unsupported_media", medium: "image" }]);
  });

  test("an image by uri is skipped as no_bytes", () => {
    const uri = { kind: "file", mediaType: "image/png", source: { kind: "uri", uri: "https://x.test/a.png" } };
    expect(embeddingInputsOf(user(uri), WITH_IMAGES).skipped).toMatchObject([{ reason: "no_bytes" }]);
  });

  test("reasoning, tool calls and blank text are skipped with a reason", () => {
    const message = AiMessageSchema.parse({
      id: "m",
      role: AiRole.ASSISTANT,
      content: [
        { kind: "reasoning", text: "thinking" },
        { kind: "tool_use", toolUseId: "t1", name: "n", input: {} },
        { kind: "text", text: "   \n" },
        { kind: "text", text: "the answer" },
      ],
    });
    const { inputs, skipped } = embeddingInputsOf(message, TEXT_ONLY);
    expect(inputs.map((i) => i.input)).toEqual(["the answer"]);
    expect(skipped.map((s) => s.reason)).toEqual(["reasoning", "tool_use", "empty_text"]);
  });

  test("a document file is skipped as unsupported_media", () => {
    const pdf = { kind: "file", mediaType: "application/pdf", name: "doc", source: { kind: "bytes", data: new Uint8Array([1]) } };
    expect(embeddingInputsOf(user(pdf), WITH_IMAGES).skipped).toMatchObject([{ reason: "unsupported_media", medium: "file" }]);
  });
});

// ── client.embed with files ───────────────────────────────────────────────────

class Recorder implements IAiBinding {
  readonly shape = BINDING_SHAPE_CHAT;
  readonly requests: EmbedRequest[] = [];
  async embed(request: EmbedRequest): Promise<AiTurn> {
    this.requests.push(request);
    const n = request.inputs.length;
    return AiTurnSchema.parse({
      message: {
        id: null,
        role: AiRole.ASSISTANT,
        content: Array.from({ length: n }, (_, i) => ({ kind: "embedding", vector: [i, 0.5, 0.25] })),
      },
      stopReason: AiStopReason.EndTurn,
      usage: { inputTokens: n, outputTokens: 0 },
    });
  }
  async *stream(): AsyncGenerator<never> {
    throw new Error("an embedding call is not streamed");
  }
}

function clientWith() {
  const binding = new Recorder();
  const provider = AiProviderSchema.parse({ id: "fake", protocol: "p" });
  const model = (id: string, capabilities: ReturnType<typeof textInEmbeddingOut>) =>
    AiProviderModelSchema.parse({ providerId: "fake", id, settings: modelSettingsOf(capabilities) });
  const catalogue = new InMemoryCatalogue({
    providers: [provider],
    providerModels: [
      model("mm", multimodalInEmbeddingOut({ inputTokens: 128, dimensions: [256, 384], modalities: [AiFileMedium.Image], inputsPerCall: 8 })),
      model("txt", textInEmbeddingOut({ inputTokens: 128, dimensions: [256], inputsPerCall: 8 })),
    ],
  });
  return { binding, client: new AiClient(catalogue, () => binding, { ids: countingIds("m") }) };
}

describe("client.embed with files", () => {
  test("texts and image files in one call give one vector each, in order, with usage", async () => {
    const { binding, client } = clientWith();
    const image = AiFileSchema.parse(png());
    const result = (await client.embed("fake:mm", ["a", image, "b"])) as AiTurn;
    expect(isAiCallError(result)).toBe(false);
    expect(result.message.content.map((p) => p.kind)).toEqual(["embedding", "embedding", "embedding"]);
    expect(result.usage.inputTokens).toBe(3);
    expect(binding.requests[0]!.inputs.map((p) => p.kind)).toEqual(["text", "file", "text"]);
    // a lone file is one input
    expect(((await client.embed("fake:mm", image)) as AiTurn).message.content).toHaveLength(1);
  });

  test("a file the model's media do not list is refused as unsupported_media, before the binding", async () => {
    const { binding, client } = clientWith();
    const refused = (await client.embed("fake:txt", [AiFileSchema.parse(png())])) as AiCallError;
    expect(refused).toMatchObject({ kind: "request", code: "unsupported_media" });
    expect(refused.message).toContain("file:image");
    expect(binding.requests).toHaveLength(0);
    // other refusals keep their code
    expect(await client.embed("fake:txt", "x", { dimensions: 7 })).toMatchObject({ code: "unsupported_setting" });
  });

  test("a file without bytes, or a malformed one, is an invalid request", async () => {
    const { client } = clientWith();
    const uri = AiFileSchema.parse({ kind: "file", mediaType: "image/png", source: { kind: "uri", uri: "https://x.test/a.png" } });
    expect(await client.embed("fake:mm", uri)).toMatchObject({ code: "invalid_request" });
    expect(await client.embed("fake:mm", { kind: "file", mediaType: "image/png" } as never)).toMatchObject({ code: "invalid_request" });
  });

  test("text-only calls are unchanged", async () => {
    const { binding, client } = clientWith();
    await client.embed("fake:txt", "one");
    expect(binding.requests[0]!.inputs).toMatchObject([{ kind: "text", text: "one" }]);
  });
});

// ── capabilities and the bindings' request builders ───────────────────────────

const bedrockProvider = AiProviderSchema.parse({ id: "bedrock", protocol: "bedrock_converse" });

describe("embedding media", () => {
  test("Bedrock models report the media they are wired for", () => {
    const capabilities = (id: string) => describeModel(bedrockProvider, id)!.settings;
    const media = (id: string) => [...(capabilities(id).input.modalities ?? [])].sort();
    expect(media("amazon.titan-embed-image-v1")).toEqual(["image", "text"]);
    expect(media("amazon.titan-embed-text-v2:0")).toEqual(["text"]);
    expect(media("cohere.embed-multilingual-v3")).toEqual(["text"]);
    expect(media("cohere.embed-v4:0")).toEqual(["text"]);
    expect(capabilities("amazon.titan-embed-image-v1").output.dimensions?.has(384)).toBe(true);
  });

  test("the Titan multimodal request carries an image as base64 and a text as inputText, at the asked size", () => {
    const family = bedrock.familyOf("eu.amazon.titan-embed-image-v1") as bedrock.EmbedFamily;
    const settings = AiResolvedEmbeddingSettingsSchema.parse({ modelId: "amazon.titan-embed-image-v1", dimensions: 384 });
    const image = AiFileSchema.parse(png());
    expect(family.body([image], settings)).toEqual({
      inputImage: Buffer.from(PNG).toString("base64"),
      embeddingConfig: { outputEmbeddingLength: 384 },
    });
    expect(family.body(["a cat"], settings)).toMatchObject({ inputText: "a cat" });
    expect(bedrock.inputsOf([{ kind: "text", text: "a" }, image] as never, family)).toHaveLength(2);
    const textFamily = bedrock.familyOf("amazon.titan-embed-text-v2:0") as bedrock.EmbedFamily;
    expect(bedrock.inputsOf([image], textFamily)).toMatchObject({ code: "unsupported_content" });
  });

  test("the Ollama request refuses an image, and takes text files as text", () => {
    const build = (content: Record<string, unknown>[]) =>
      embedRequest(
        {
          inputs: AiMessageSchema.parse({ role: AiRole.USER, content }).content,
          settings: AiResolvedEmbeddingSettingsSchema.parse({ kind: "embedding", modelId: "nomic" }),
        },
        { contextTokens: 2048 },
      );
    expect(build([png()])).toMatchObject({ code: "unsupported_content" });
    const note = { kind: "file", mediaType: "text/plain", name: "note", source: { kind: "bytes", data: new TextEncoder().encode("hi") } };
    expect(build([note, { kind: "text", text: "yo" }])).toMatchObject({ input: ["hi", "yo"], truncate: false });
  });
});
