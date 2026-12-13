import { describe, expect, test } from "bun:test";

import { merged } from "@agent-harness/core/Base";
import {
  AiToolChoiceSchema,
  AiAudioGenerationSettingsSchema,
  AiEmbeddingGenerationSettingsSchema,
  AiGenerationSettingsSchema,
  AiImageGenerationSettingsSchema,
  AiResolvedEmbeddingSettingsSchema,
  AiResolvedTextSettingsSchema,
  AiTextGenerationSettingsSchema,
  AiVideoGenerationSettingsSchema,
  aiToolChoiceAny,
  aiToolChoiceNamed,
} from "@agent-harness/core/generation/Settings";
import {
  embeddingSelection,
  selectionKnobs,
  selectionSettings,
  textSelection,
} from "@agent-harness/core/generation/Selection";

describe("model-free text settings", () => {
  test("every knob is optional, and bounded as it is set", () => {
    expect(AiTextGenerationSettingsSchema.parse({})).toEqual({});
    expect(() => AiTextGenerationSettingsSchema.parse({ temperature: 2 })).toThrow();
    expect(() => AiTextGenerationSettingsSchema.parse({ temperature: -0.1 })).toThrow();
    expect(() => AiTextGenerationSettingsSchema.parse({ topP: 1.5 })).toThrow();
    expect(() => AiTextGenerationSettingsSchema.parse({ maxOutputTokens: 0 })).toThrow();
    expect(() => AiTextGenerationSettingsSchema.parse({ reasoningBudgetTokens: 0 })).toThrow();
    expect(AiTextGenerationSettingsSchema.parse({ temperature: 0, topP: 1 })).toEqual({ temperature: 0, topP: 1 });
  });

  test("an empty stop sequence is refused", () => {
    expect(() => AiTextGenerationSettingsSchema.parse({ stopSequences: ["a", ""] })).toThrow(/empty string/);
  });

  test("an unknown knob is refused", () => {
    expect(() => AiTextGenerationSettingsSchema.parse({ model: "x" })).toThrow();
    expect(() => AiTextGenerationSettingsSchema.parse({ bogus: 1 })).toThrow();
  });

  test("null means left out, never a value", () => {
    expect(AiTextGenerationSettingsSchema.parse({ temperature: null, topP: 0.5 })).toEqual({ topP: 0.5 });
  });

  test("a tool choice is any tool or one named tool", () => {
    expect(aiToolChoiceAny()).toEqual({ any: true, name: null });
    expect(aiToolChoiceNamed("search")).toEqual({ any: false, name: "search" });
    expect(() => AiToolChoiceSchema.parse({})).toThrow(/any tool, or one named tool/);
    expect(() => AiToolChoiceSchema.parse({ any: true, name: "x" })).toThrow(/any tool, or one named tool/);
    expect(() => AiToolChoiceSchema.parse({ name: "" })).toThrow();
  });
});

describe("resolved text settings", () => {
  test("a call always has a ceiling and a model, and stop sequences default to none", () => {
    expect(() => AiResolvedTextSettingsSchema.parse({ modelId: "m" })).toThrow();
    expect(() => AiResolvedTextSettingsSchema.parse({ maxOutputTokens: 10 })).toThrow();
    const settings = AiResolvedTextSettingsSchema.parse({ modelId: "m", maxOutputTokens: 10 });
    expect(settings.kind).toBe("text");
    expect(settings.stopSequences).toEqual([]);
  });

  test("a reasoning budget needs reasoning on", () => {
    const budget = { modelId: "m", maxOutputTokens: 1000, reasoningBudgetTokens: 100 };
    expect(() => AiResolvedTextSettingsSchema.parse(budget)).toThrow(/needs reasoning to be on/);
    expect(() => AiResolvedTextSettingsSchema.parse({ ...budget, reasoning: "off" })).toThrow(/needs reasoning to be on/);
    expect(() => AiResolvedTextSettingsSchema.parse({ ...budget, reasoning: "high" })).not.toThrow();
  });

  test("a reasoning budget must be smaller than the output ceiling", () => {
    const over = { modelId: "m", maxOutputTokens: 100, reasoningBudgetTokens: 100, reasoning: "high" };
    expect(() => AiResolvedTextSettingsSchema.parse(over)).toThrow(/smaller than max_output_tokens/);
  });

  test("an empty stop sequence is refused here too", () => {
    expect(() => AiResolvedTextSettingsSchema.parse({ modelId: "m", maxOutputTokens: 1, stopSequences: [""] })).toThrow(
      /empty string/,
    );
  });
});

describe("settings by kind", () => {
  test("the union dispatches on kind, and refuses a knob from another kind", () => {
    const image = AiGenerationSettingsSchema.parse({ kind: "image", modelId: "i" });
    expect(image.kind).toBe("image");
    expect(() => AiGenerationSettingsSchema.parse({ kind: "text", modelId: "m", maxOutputTokens: 5, voice: "v" })).toThrow();
    expect(() => AiGenerationSettingsSchema.parse({ kind: "nope", modelId: "m" })).toThrow();
  });

  test("an image takes a size or an aspect ratio, never both", () => {
    const size = { width: 10, height: 10 };
    expect(() => AiImageGenerationSettingsSchema.parse({ modelId: "i", size, aspectRatio: "1:1" })).toThrow(
      /a size or an aspect_ratio, not both/,
    );
    expect(() => AiImageGenerationSettingsSchema.parse({ modelId: "i", size })).not.toThrow();
  });

  test("an aspect ratio must look like 16:9", () => {
    for (const bad of ["16/9", "0:9", "16:", "wide"]) {
      expect(() => AiImageGenerationSettingsSchema.parse({ modelId: "i", aspectRatio: bad })).toThrow(/must look like 16:9/);
      expect(() => AiVideoGenerationSettingsSchema.parse({ modelId: "v", durationSeconds: 5, aspectRatio: bad })).toThrow(
        /must look like 16:9/,
      );
    }
    expect(AiImageGenerationSettingsSchema.parse({ modelId: "i", aspectRatio: "16:9" }).aspectRatio).toBe("16:9");
  });

  test("an output media type is normalised and must be of the medium", () => {
    expect(AiImageGenerationSettingsSchema.parse({ modelId: "i" }).outputMediaType).toBe("image/png");
    expect(AiImageGenerationSettingsSchema.parse({ modelId: "i", outputMediaType: "image/jpg" }).outputMediaType).toBe(
      "image/jpeg",
    );
    expect(() => AiImageGenerationSettingsSchema.parse({ modelId: "i", outputMediaType: "audio/mpeg" })).toThrow(
      /is not image/,
    );
    expect(() => AiImageGenerationSettingsSchema.parse({ modelId: "i", outputMediaType: "image/x-unknown" })).toThrow();
    expect(AiAudioGenerationSettingsSchema.parse({ modelId: "a", voice: "v" }).outputMediaType).toBe("audio/mpeg");
    expect(() => AiAudioGenerationSettingsSchema.parse({ modelId: "a", voice: "v", outputMediaType: "image/png" })).toThrow(
      /is not audio/,
    );
  });

  test("bounds: image count 1..10, video count 1..4, audio speed (0, 4], a voice is required", () => {
    expect(() => AiImageGenerationSettingsSchema.parse({ modelId: "i", count: 11 })).toThrow();
    expect(() => AiImageGenerationSettingsSchema.parse({ modelId: "i", count: 0 })).toThrow();
    expect(() => AiVideoGenerationSettingsSchema.parse({ modelId: "v", durationSeconds: 5, count: 5 })).toThrow();
    expect(() => AiVideoGenerationSettingsSchema.parse({ modelId: "v", durationSeconds: 0 })).toThrow();
    expect(() => AiAudioGenerationSettingsSchema.parse({ modelId: "a", voice: "v", speed: 0 })).toThrow();
    expect(() => AiAudioGenerationSettingsSchema.parse({ modelId: "a", voice: "v", speed: 4.5 })).toThrow();
    expect(() => AiAudioGenerationSettingsSchema.parse({ modelId: "a" })).toThrow();
  });

  test("a video output uri needs a scheme", () => {
    const base = { modelId: "v", durationSeconds: 5 };
    expect(() => AiVideoGenerationSettingsSchema.parse({ ...base, outputUri: "bucket/key" })).toThrow(/needs a scheme/);
    expect(AiVideoGenerationSettingsSchema.parse({ ...base, outputUri: "s3://bucket/key" }).outputUri).toBe("s3://bucket/key");
  });

  test("embedding knobs are bounded, and resolved ones carry the model", () => {
    expect(() => AiEmbeddingGenerationSettingsSchema.parse({ dimensions: 0 })).toThrow();
    expect(() => AiEmbeddingGenerationSettingsSchema.parse({ purpose: "fun" })).toThrow();
    expect(() => AiResolvedEmbeddingSettingsSchema.parse({})).toThrow();
    expect(AiResolvedEmbeddingSettingsSchema.parse({ modelId: "e", dimensions: 256 }).kind).toBe("embedding");
  });
});

describe("selections", () => {
  test("a selection is a kind's settings plus the model, as one flat value", () => {
    const selection = textSelection({ model: "bedrock-eu:sonnet", temperature: 0.2 });
    expect(selection.model).toBe("bedrock-eu:sonnet");
    expect(selection.temperature).toBe(0.2);
    expect(selection.kind).toBe("text");
  });

  test("the model, when given, is not empty; and every knob is bounded as it is set", () => {
    expect(() => textSelection({ model: "" })).toThrow();
    expect(() => textSelection({ temperature: 2 })).toThrow();
    expect(() => embeddingSelection({ dimensions: -1 })).toThrow();
  });

  test("knobs() is the ones that were set, without the model", () => {
    expect(selectionKnobs(textSelection({ model: "p:m", temperature: 0.2, topP: 0.9 }))).toEqual({
      temperature: 0.2,
      topP: 0.9,
    });
    expect(selectionKnobs(textSelection({ model: "p:m" }))).toEqual({});
    expect(selectionKnobs(embeddingSelection({ model: "p:e", dimensions: 256 }))).toEqual({ dimensions: 256 });
  });

  test("settings() is the same knobs with no model, to hold constant while the model changes", () => {
    const settings = selectionSettings(textSelection({ model: "p:m", temperature: 0.2 }));
    expect(settings).toEqual({ temperature: 0.2 });
    expect("model" in settings).toBe(false);
    expect(selectionSettings(embeddingSelection({ model: "p:e", purpose: "query" }))).toEqual({ purpose: "query" });
  });

  test("a layer that leaves the model out inherits it, and each knob merges on its own", () => {
    const agent = textSelection({ model: "bedrock-eu:sonnet", temperature: 0.2, maxOutputTokens: 500 });
    const session = textSelection({ topP: 0.9, maxOutputTokens: 800 });
    const result = merged(agent, session);
    expect(result.model).toBe("bedrock-eu:sonnet");
    expect(result.temperature).toBe(0.2);
    expect(result.topP).toBe(0.9);
    expect(result.maxOutputTokens).toBe(800);
  });

  test("model is last-wins", () => {
    const result = merged(textSelection({ model: "a:m" }), textSelection({ model: "b:m" }));
    expect(result.model).toBe("b:m");
  });

  test("a null in a layer is left out, never a value that clears what is below", () => {
    const result = merged(textSelection({ model: "a:m", temperature: 0.2 }), textSelection({ temperature: null as never }));
    expect(result.temperature).toBe(0.2);
  });
});
