import { describe, expect, test } from "bun:test";

import { embeddingInputsOf } from "@agent-harness/core/EmbeddingInputs";
import { toChatRequest } from "@agent-harness/core/converters/Chat";
import type { ChatInput } from "@agent-harness/core/converters/Chat";
import { checkChat, unsupportedEmbedding } from "@agent-harness/core/Execution";
import { isAiCallError } from "@agent-harness/core/generation/Result";
import {
  AiReasoningEffort,
  AiResolvedEmbeddingSettingsSchema,
  AiResolvedTextSettingsSchema,
  aiReasoningEffortFromStandard,
  aiReasoningEffortToStandard,
} from "@agent-harness/core/generation/Settings";
import { AiFileMedium } from "@agent-harness/core/Media";
import { AiMessageSchema, AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import {
  AiInputCapabilitiesSchema,
  AiModalityLimitsSchema,
  AiOutputModality,
  AiParameter,
  dimensionsDescriptor,
  isInputModality,
  isOutputModality,
  multimodalInEmbeddingOut,
  multimodalInTextOut,
  partitionModalities,
  reasoningFromEfforts,
  supports,
  supportsStructuredOutput,
  supportsTools,
  textInEmbeddingOut,
  textInTextOut,
  textLimits,
} from "@agent-harness/core/models/Capabilities";
import {
  AiLabModelSchema,
  AiModelSettingsSchema,
  AiProviderModelSchema,
  AiProviderSchema,
  AiResolutionError,
  modelSettingsOf,
  resolve,
} from "@agent-harness/core/models/Catalogue";

const file = (mediaType: string, size: number, name?: string): Record<string, unknown> => ({
  kind: "file",
  mediaType,
  source: { kind: "bytes", data: new Uint8Array(size) },
  ...(name === undefined ? {} : { name }),
});
const user = (...content: Record<string, unknown>[]) => AiMessageSchema.parse({ id: "m1", role: AiRole.USER, content });

function textContext(...content: Record<string, unknown>[]): ChatInput {
  return {
    messages: [user({ kind: "text", text: "look" }, ...content)],
    settings: AiResolvedTextSettingsSchema.parse({ modelId: "m", maxOutputTokens: 100 }),
  };
}

type Capabilities = Parameters<typeof checkChat>[0];

function checked(capabilities: Capabilities, input: ChatInput, requireParameters = false): ReturnType<typeof checkChat> {
  const request = toChatRequest(input);
  if (!request.ok) throw new Error(request.error.message);
  return checkChat(capabilities, request.value, { requireParameters });
}

const refusal = (capabilities: Capabilities, input: ChatInput, requireParameters = false): string | null => {
  const result = checked(capabilities, input, requireParameters);
  return isAiCallError(result) ? result.message : null;
};

const droppedBy = (capabilities: Capabilities, input: ChatInput): string[] => {
  const result = checked(capabilities, input);
  return isAiCallError(result) ? [] : result.report.dropped.map((entry) => entry.field);
};

const VISION = multimodalInTextOut({
  modalities: [AiFileMedium.Image, AiFileMedium.File],
  contextTokens: 1000,
  outputTokens: 100,
  limits: {
    image: { formats: ["image/png", "image/jpeg"], maxBytes: 100, maxItems: 2 },
    file: { maxBytes: 1000, maxItems: 1 },
  },
});

describe("modalities", () => {
  test("the closed enums carry the standard's spellings", () => {
    expect(Object.values(AiFileMedium).sort()).toEqual(["audio", "file", "image", "text", "video"]);
    expect(Object.values(AiOutputModality).sort()).toEqual(["audio", "decisions", "embeddings", "image", "rerank", "text", "video"]);
    expect(isInputModality("file")).toBe(true);
    expect(isInputModality("document")).toBe(false);
    expect(isOutputModality("embeddings")).toBe(true);
    expect(isOutputModality("embedding")).toBe(false);
  });

  test("partitionModalities keeps the unknown spellings for the parser to warn about", () => {
    const split = partitionModalities(["text", "hologram", "image"], isInputModality);
    expect([...split.known].sort()).toEqual(["image", "text"]);
    expect(split.unknown).toEqual(["hologram"]);
  });

  test("the text limit is the context window, in one place", () => {
    expect(textLimits(VISION)).toEqual({ maxContextLength: 1000 });
    expect(() => AiModalityLimitsSchema.parse({ text: { maxContextLength: 1 } })).toThrow();
  });
});

describe("the gate and modality limits", () => {
  test("a format outside the limit is refused before the call, naming the limit", () => {
    const message = refusal(VISION, textContext(file("image/gif", 10)));
    expect(message).toContain("file:image format image/gif");
    expect(message).toContain("image/png, image/jpeg");
  });

  test("bytes above the limit are refused, at the limit they pass", () => {
    expect(refusal(VISION, textContext(file("image/png", 101)))).toContain("file:image 101 bytes (at most 100)");
    expect(refusal(VISION, textContext(file("image/png", 100)))).toBeNull();
  });

  test("more files than the limit allows are refused, counted across the call", () => {
    const three = textContext(file("image/png", 1), file("image/png", 2), file("image/jpeg", 3));
    expect(refusal(VISION, three)).toContain("file:image 3 files (at most 2)");
    expect(refusal(VISION, textContext(file("image/png", 1), file("image/png", 2)))).toBeNull();
  });

  test("a document file is checked against its own limits", () => {
    expect(refusal(VISION, textContext(file("application/pdf", 2000, "big")))).toContain("file:file 2000 bytes (at most 1000)");
    expect(refusal(VISION, textContext(file("application/pdf", 10, "a"), file("application/pdf", 10, "b")))).toContain(
      "file:file 2 files (at most 1)",
    );
  });

  test("an unset limit is unchecked", () => {
    const open = multimodalInTextOut({ modalities: [AiFileMedium.Image], contextTokens: 1000, outputTokens: 100 });
    expect(refusal(open, textContext(file("image/gif", 30_000_000), file("image/png", 1), file("image/png", 1)))).toBeNull();
  });

  test("a medium the model does not take is still refused as file:<medium>", () => {
    expect(refusal(VISION, textContext(file("video/mp4", 1)))).toBe("model 'm' does not support: file:video");
  });

  test("an embedding call refused only for a limit is unsupported_media", () => {
    const model = multimodalInEmbeddingOut({
      inputTokens: 100,
      dimensions: [8],
      modalities: [AiFileMedium.Image],
      limits: { image: { maxBytes: 5 } },
    });
    const request = { inputs: user(file("image/png", 6)).content, settings: AiResolvedEmbeddingSettingsSchema.parse({ modelId: "e" }) };
    expect(unsupportedEmbedding(model, request)?.code).toBe("unsupported_media");
  });

  test("limits spell media types canonically", () => {
    const parsed = AiModalityLimitsSchema.parse({ image: { formats: ["IMAGE/JPG", "image/png; q=1"] } });
    expect(parsed.image?.formats).toEqual(["image/jpeg", "image/png"]);
  });
});

describe("embeddingInputsOf and image limits", () => {
  const model = multimodalInEmbeddingOut({
    inputTokens: 100,
    dimensions: [8],
    modalities: [AiFileMedium.Image],
    limits: { image: { formats: ["image/png"], maxBytes: 10, maxItems: 1 } },
  });

  test("a format not listed is unsupported_media", () => {
    const result = embeddingInputsOf(user(file("image/jpeg", 1)), model);
    expect(result.inputs).toEqual([]);
    expect(result.skipped).toMatchObject([{ reason: "unsupported_media", medium: "image" }]);
  });

  test("too many bytes is over_limit", () => {
    expect(embeddingInputsOf(user(file("image/png", 11)), model).skipped).toMatchObject([{ reason: "over_limit", medium: "image" }]);
  });

  test("images beyond maxItems are over_limit, the first still embeds", () => {
    const result = embeddingInputsOf(user(file("image/png", 1), file("image/png", 2)), model);
    expect(result.inputs.length).toBe(1);
    expect(result.skipped).toMatchObject([{ partIndex: 1, reason: "over_limit" }]);
  });
});

describe("supported parameters drive the gate", () => {
  const settings = (values: Record<string, unknown>): ChatInput => ({
    messages: [aiMessageFromText(AiRole.USER, "hi")],
    settings: AiResolvedTextSettingsSchema.parse({ modelId: "m", maxOutputTokens: 100, ...values }),
  });

  test("the flags are read from the set", () => {
    const chat = textInTextOut({ contextTokens: 100, outputTokens: 100, structured: true });
    expect(supportsTools(chat)).toBe(true);
    expect(supportsStructuredOutput(chat)).toBe(true);
    expect(supports(chat, AiParameter.Temperature)).toBe(true);
    const bare = textInTextOut({ contextTokens: 100, outputTokens: 100, sampling: false, tools: false });
    expect(supportsTools(bare)).toBe(false);
    expect(supportsStructuredOutput(bare)).toBe(false);
    expect(supports(bare, AiParameter.TopP)).toBe(false);
    expect(chat.input.parameters.has(AiParameter.MaxTokens)).toBe(true);
  });

  test("temperature is dropped when the parameter is absent, top_p when it is; require_parameters refuses it", () => {
    const base = textInTextOut({ contextTokens: 100, outputTokens: 100 });
    const onlyTopP = AiInputCapabilitiesSchema.parse({
      ...base.input,
      parameters: new Set([AiParameter.TopP, AiParameter.MaxTokens]),
    });
    const capabilities = { ...base, input: onlyTopP };
    expect(refusal(capabilities, settings({ temperature: 0.5 }))).toBeNull();
    expect(droppedBy(capabilities, settings({ temperature: 0.5 }))).toEqual(["temperature"]);
    expect(refusal(capabilities, settings({ temperature: 0.5 }), true)).toContain("temperature");
    expect(droppedBy(capabilities, settings({ topP: 0.5 }))).toEqual([]);
    expect(refusal(capabilities, settings({ temperature: 0.5, topP: 0.5 }), true)).not.toContain("top_p");
  });

  test("a model with neither drops both (or refuses both), one that takes both accepts both", () => {
    const bare = textInTextOut({ contextTokens: 100, outputTokens: 100, sampling: false });
    expect(droppedBy(bare, settings({ temperature: 0.5, topP: 0.5 }))).toEqual(["temperature", "top_p"]);
    expect(refusal(bare, settings({ temperature: 0.5, topP: 0.5 }), true)).toContain("temperature, top_p");
    const full = textInTextOut({ contextTokens: 100, outputTokens: 100 });
    expect(refusal(full, settings({ temperature: 0.5, topP: 0.5 }))).toBeNull();
  });

  test("response_format needs structured_outputs or response_format, and is dropped without them", () => {
    const format = { responseFormat: { type: "json" } };
    expect(droppedBy(textInTextOut({ contextTokens: 100, outputTokens: 100 }), settings(format))).toEqual(["response_format"]);
    expect(refusal(textInTextOut({ contextTokens: 100, outputTokens: 100 }), settings(format), true)).toContain("response_format");
    expect(refusal(textInTextOut({ contextTokens: 100, outputTokens: 100, structured: true }), settings(format))).toBeNull();
    const viaParameter = textInTextOut({ contextTokens: 100, outputTokens: 100, parameters: [AiParameter.StructuredOutputs] });
    expect(refusal(viaParameter, settings(format))).toBeNull();
  });
});

describe("the reasoning object", () => {
  const settings = (reasoning: string): ChatInput => ({
    messages: [aiMessageFromText(AiRole.USER, "hi")],
    settings: AiResolvedTextSettingsSchema.parse({ modelId: "m", maxOutputTokens: 100, reasoning }),
  });

  test("mandatory reasoning has no off, and off is refused", () => {
    const always = textInTextOut({
      contextTokens: 100,
      outputTokens: 100,
      reasoning: reasoningFromEfforts([AiReasoningEffort.Medium, AiReasoningEffort.High]),
    });
    expect(always.input.reasoning.mandatory).toBe(true);
    expect(refusal(always, settings("off"))).toContain("reasoning=off (one of: medium, high)");
    expect(refusal(always, settings("high"))).toBeNull();
  });

  test("a binary thinker is not mandatory and takes off; minimal is accepted where declared", () => {
    const model = textInTextOut({
      contextTokens: 100,
      outputTokens: 100,
      reasoning: reasoningFromEfforts([AiReasoningEffort.Off, AiReasoningEffort.Minimal, AiReasoningEffort.High], true),
    });
    expect(model.input.reasoning.mandatory).toBe(false);
    expect(model.input.reasoning.supportsMaxTokens).toBe(true);
    expect(refusal(model, settings("off"))).toBeNull();
    expect(refusal(model, settings("minimal"))).toBeNull();
    expect(refusal(model, settings("low"))).toBeNull();
  });

  test("a model that does not reason refuses an effort, but not off", () => {
    const plain = textInTextOut({ contextTokens: 100, outputTokens: 100 });
    expect(refusal(plain, settings("off"))).toBeNull();
    expect(refusal(plain, settings("minimal"))).toContain("reasoning");
  });

  test("a budget needs supportsMaxTokens", () => {
    const context: ChatInput = {
      messages: [aiMessageFromText(AiRole.USER, "hi")],
      settings: AiResolvedTextSettingsSchema.parse({
        modelId: "m",
        maxOutputTokens: 100,
        reasoning: "high",
        reasoningBudgetTokens: 10,
      }),
    };
    const model = (budget: boolean) =>
      textInTextOut({ contextTokens: 100, outputTokens: 100, reasoning: reasoningFromEfforts(["off", "high"], budget) });
    expect(refusal(model(false), context)).toContain("reasoning_budget_tokens");
    expect(refusal(model(true), context)).toBeNull();
  });

  test("the object is checked: off exactly when not mandatory, a default among the efforts", () => {
    const parse = (reasoning: Record<string, unknown>) =>
      AiInputCapabilitiesSchema.parse({ modalities: new Set(["text"]), maxTokens: 10, reasoning });
    expect(() => parse({ mandatory: true, supportedEfforts: new Set(["off", "high"]) })).toThrow(/exactly when reasoning is not mandatory/);
    expect(() => parse({ mandatory: false, supportedEfforts: new Set(["high"]) })).toThrow(/exactly when/);
    expect(() => parse({ mandatory: true })).toThrow(/declares its supported efforts/);
    expect(() => parse({ supportedEfforts: new Set(["off", "high"]), defaultEffort: "low" })).toThrow(/default effort/);
  });

  test("the standard's none is our off, every other effort is spelled alike", () => {
    expect(aiReasoningEffortFromStandard("none")).toBe(AiReasoningEffort.Off);
    expect(aiReasoningEffortFromStandard("minimal")).toBe(AiReasoningEffort.Minimal);
    expect(aiReasoningEffortFromStandard("off")).toBe(AiReasoningEffort.Off);
    expect(aiReasoningEffortFromStandard("turbo")).toBeUndefined();
    expect(aiReasoningEffortToStandard(AiReasoningEffort.Off)).toBe("none");
    expect(aiReasoningEffortToStandard(AiReasoningEffort.XHigh)).toBe("xhigh");
  });
});

describe("embedding capabilities", () => {
  test("inputsPerCall and mixedInputs default to one per call and one vector per input", () => {
    const embedder = textInEmbeddingOut({ inputTokens: 10, dimensions: [8] });
    expect(embedder.input.inputsPerCall).toBe(1);
    expect(embedder.input.mixedInputs).toBe(false);
    const mixed = multimodalInEmbeddingOut({
      inputTokens: 10,
      dimensions: [8],
      modalities: [AiFileMedium.Image],
      inputsPerCall: 16,
      mixedInputs: true,
    });
    expect(mixed.input.inputsPerCall).toBe(16);
    expect(mixed.input.mixedInputs).toBe(true);
  });

  test("the gate counts inputs against inputsPerCall", () => {
    const embedder = textInEmbeddingOut({ inputTokens: 10, dimensions: [8], inputsPerCall: 2 });
    const request = {
      inputs: user({ kind: "text", text: "a" }, { kind: "text", text: "b" }, { kind: "text", text: "c" }).content,
      settings: AiResolvedEmbeddingSettingsSchema.parse({ modelId: "e" }),
    };
    expect(unsupportedEmbedding(embedder, request)?.message).toContain("inputs=3 (at most 2)");
  });

  test("the dimensions are the standard's enum descriptor, the default being the catalogue's", () => {
    const embedder = textInEmbeddingOut({ inputTokens: 10, dimensions: [512, 256] });
    expect(dimensionsDescriptor(embedder.output)).toEqual({ type: "enum", values: [256, 512] });
    expect(dimensionsDescriptor(embedder.output, 256)).toEqual({ type: "enum", values: [256, 512], default: 256 });
  });
});

describe("layers may only narrow limits, parameters and efforts", () => {
  const lab = AiLabModelSchema.parse({
    id: "lab-model",
    labId: "lab",
    name: "Lab model",
    settings: modelSettingsOf(
      multimodalInTextOut({
        modalities: [AiFileMedium.Image],
        contextTokens: 1000,
        outputTokens: 500,
        limits: { image: { formats: ["image/png", "image/jpeg"], maxBytes: 100, maxItems: 4 } },
        reasoning: reasoningFromEfforts([AiReasoningEffort.Off, AiReasoningEffort.Low, AiReasoningEffort.High]),
      }),
    ),
  });
  const provider = AiProviderSchema.parse({ id: "p", protocol: "x" });
  const served = (settings: Record<string, unknown>) =>
    AiProviderModelSchema.parse({
      providerId: "p",
      id: "m",
      labModelId: "lab-model",
      settings: AiModelSettingsSchema.parse(settings),
    });

  test("a smaller maximum and a subset of formats narrow, the rest is inherited", () => {
    const narrowed = resolve(provider, served({ input: { limits: { image: { maxBytes: 50, formats: ["image/png"] } } } }), lab);
    expect(narrowed.capabilities.input.limits.image).toEqual({ formats: ["image/png"], maxBytes: 50, maxItems: 4 });
  });

  test("a larger maximum or another format is refused", () => {
    expect(() => resolve(provider, served({ input: { limits: { image: { maxBytes: 101 } } } }), lab)).toThrow(
      /may only narrow 'limits.image.maxBytes'/,
    );
    expect(() => resolve(provider, served({ input: { limits: { image: { maxItems: 5 } } } }), lab)).toThrow(AiResolutionError);
    expect(() => resolve(provider, served({ input: { limits: { image: { formats: ["image/gif"] } } } }), lab)).toThrow(
      /may only narrow 'limits.image.formats'; it adds \[image\/gif\]/,
    );
  });

  test("a limit the lab left unset may be set by a provider", () => {
    const set = resolve(provider, served({ input: { limits: { file: { maxBytes: 9 } } } }), lab);
    expect(set.capabilities.input.limits.file).toEqual({ maxBytes: 9 });
  });

  test("parameters and supported efforts only narrow", () => {
    const widened = served({ input: { parameters: new Set([AiParameter.Temperature, AiParameter.Tools]) } });
    expect(resolve(provider, widened, lab).capabilities.input.parameters.size).toBe(2);
    expect(() => resolve(provider, served({ input: { parameters: new Set([AiParameter.Verbosity]) } }), lab)).toThrow(
      /may only narrow 'parameters'; it adds \[verbosity\]/,
    );
    expect(() =>
      resolve(provider, served({ input: { reasoning: { supportedEfforts: new Set(["off", "max"]) } } }), lab),
    ).toThrow(/may only narrow 'reasoning.supportedEfforts'; it adds \[max\]/);
    const narrower = resolve(provider, served({ input: { reasoning: { supportedEfforts: new Set(["off", "low"]) } } }), lab);
    expect([...narrower.capabilities.input.reasoning.supportedEfforts].sort()).toEqual(["low", "off"]);
  });
});

describe("card and offering attributes", () => {
  const settings = modelSettingsOf(textInTextOut({ contextTokens: 100, outputTokens: 10 }));

  test("a lab model carries its card attributes, an offering its own", () => {
    const lab = AiLabModelSchema.parse({
      id: "m",
      labId: "lab",
      name: "M",
      settings,
      description: "A model.",
      expiresOn: "2027-01-31",
      knowledgeCutoff: "2025-04",
      tokenizer: "Claude",
      instructType: "chatml",
      isModerated: false,
    });
    expect(lab.tokenizer).toBe("Claude");
    const offering = AiProviderModelSchema.parse({
      providerId: "p",
      id: "m",
      maxPromptTokens: 90,
      quantization: "fp8",
      serviceTier: "priority",
      supportsImplicitCaching: true,
      discount: 0.25,
      providerName: "P",
      tag: "p/fp8",
    });
    expect(offering.discount).toBe(0.25);
    expect(() => AiProviderModelSchema.parse({ providerId: "p", id: "m", discount: 1.5 })).toThrow();
    expect(() => AiLabModelSchema.parse({ id: "m", labId: "lab", name: "M", settings, expiresOn: "soon" })).toThrow();
  });

  test("resolution keeps the prompt ceiling separate from the window and reply ceiling", () => {
    const provider = AiProviderSchema.parse({ id: "p", protocol: "x" });
    const offering = AiProviderModelSchema.parse({ providerId: "p", id: "m", settings, maxPromptTokens: 60 });
    const { input, output } = resolve(provider, offering).capabilities;
    expect([input.maxTokens, input.maxPromptTokens, output.maxTokens]).toEqual([100, 60, 10]);
  });

  test("a model past its expiresOn resolves, flagged deprecated, with the date", () => {
    const lab = AiLabModelSchema.parse({ id: "m", labId: "lab", name: "M", settings, expiresOn: "2026-06-30" });
    const provider = AiProviderSchema.parse({ id: "p", protocol: "x" });
    const offering = AiProviderModelSchema.parse({ providerId: "p", id: "m", labModelId: "m" });
    const before = resolve(provider, offering, lab, new Date("2026-06-30T12:00:00Z"));
    const after = resolve(provider, offering, lab, new Date("2026-07-01T00:00:00Z"));
    expect([before.deprecated, after.deprecated, after.expiresOn]).toEqual([false, true, "2026-06-30"]);
    expect(resolve(provider, offering, { ...lab, expiresOn: undefined }).deprecated).toBe(false);
  });
});
