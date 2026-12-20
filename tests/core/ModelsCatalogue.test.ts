import { describe, expect, test } from "bun:test";

import { ManualClock } from "@agent-harness/core/Clock";
import { isAiCallError } from "@agent-harness/core/generation/Result";
import { AiReasoningEffort } from "@agent-harness/core/generation/Settings";
import { AiFileMedium } from "@agent-harness/core/Media";
import {
  AiInputCapabilitiesSchema,
  AiModelCapabilitiesSchema,
  AiOutputCapabilitiesSchema,
  AiOutputModality,
  AiPartialInputCapabilitiesObject,
  AiPartialOutputCapabilitiesObject,
  accepts,
  multimodalInEmbeddingOut,
  multimodalInTextOut,
  produces,
  reasoningFromEfforts,
  supportsTools,
  textInEmbeddingOut,
  textInMediaOut,
  textInTextOut,
} from "@agent-harness/core/models/Capabilities";
import {
  AiLabModelSchema,
  AiModelDefaultsSchema,
  AiModelSettingsSchema,
  AiProviderModelSchema,
  AiProviderSchema,
  AiResolutionError,
  InMemoryCatalogue,
  isResolvedModel,
  listResolved,
  modelSettingsOf,
  parseProviderModel,
  providerModelAddress,
  resolve,
  resolveAddress,
  resolvedAddress,
  strictCapabilities,
  wireId,
} from "@agent-harness/core/models/Catalogue";
import type { AiProvider, AiProviderModel } from "@agent-harness/core/models/Catalogue";
import { SEED, inMemory, runCatalogueContract } from "@agent-harness/core/models/CatalogueContract";

describe("capabilities", () => {
  test("text output declares max_tokens", () => {
    expect(() =>
      AiOutputCapabilitiesSchema.parse({ modalities: new Set([AiOutputModality.Text]) }),
    ).toThrow(/declares max_tokens/);
  });

  test("dimensions are declared exactly when the model produces embeddings", () => {
    expect(() => AiOutputCapabilitiesSchema.parse({ modalities: new Set([AiOutputModality.Embeddings]) })).toThrow(
      /dimensions are declared exactly/,
    );
    expect(() =>
      AiOutputCapabilitiesSchema.parse({
        modalities: new Set([AiOutputModality.Image]),
        dimensions: new Set([256]),
      }),
    ).toThrow(/dimensions are declared exactly/);
  });

  test("normalize is an embedding switch", () => {
    expect(() => AiOutputCapabilitiesSchema.parse({ modalities: new Set([AiOutputModality.Image]), normalize: true })).toThrow(
      /normalize is an embedding switch/,
    );
  });

  test("a model produces at least one kind and takes at least one medium", () => {
    expect(() => AiOutputCapabilitiesSchema.parse({ modalities: new Set() })).toThrow();
    expect(() => AiInputCapabilitiesSchema.parse({ modalities: new Set(), maxTokens: 10 })).toThrow();
  });

  test("the strict input defaults", () => {
    const input = AiInputCapabilitiesSchema.parse({ modalities: new Set([AiFileMedium.Text]), maxTokens: 10 });
    expect(input.inputsPerCall).toBe(1);
    expect(input.parameters.size).toBe(0);
    expect(input.mixedInputs).toBe(false);
    expect(input.cacheAfterToolResults).toBe(true);
    expect(input.reasoningReplay).toBe(true);
    expect(input.reasoning.supportedEfforts.size).toBe(0);
    expect(input.reasoning.mandatory).toBe(false);
  });

  test("every partial field is tightened by its strict child", () => {
    const strictInput = Object.keys(AiInputCapabilitiesSchema.unwrap().shape);
    for (const field of Object.keys(AiPartialInputCapabilitiesObject.shape)) {
      expect(strictInput).toContain(field);
    }
    const strictOutput = Object.keys(AiOutputCapabilitiesSchema.unwrap().shape);
    for (const field of Object.keys(AiPartialOutputCapabilitiesObject.shape)) {
      expect(strictOutput).toContain(field);
    }
    expect(AiInputCapabilitiesSchema.unwrap().shape.modalities.isOptional()).toBe(false);
    expect(AiOutputCapabilitiesSchema.unwrap().shape.modalities.isOptional()).toBe(false);
  });

  test("presets", () => {
    const chat = textInTextOut({ contextTokens: 1000, outputTokens: 100 });
    expect([...chat.input.modalities]).toEqual([AiFileMedium.Text]);
    expect(supportsTools(chat)).toBe(true);
    expect(chat.output.streaming).toBe(true);
    expect(produces(chat, AiOutputModality.Text)).toBe(true);
    expect(produces(chat, AiOutputModality.Image)).toBe(false);
    expect(accepts(chat, AiFileMedium.Image)).toBe(false);

    const vision = multimodalInTextOut({
      modalities: [AiFileMedium.Image],
      contextTokens: 1000,
      outputTokens: 100,
      reasoning: reasoningFromEfforts([AiReasoningEffort.Low]),
    });
    expect(accepts(vision, AiFileMedium.Text)).toBe(true);
    expect(accepts(vision, AiFileMedium.Image)).toBe(true);
    expect(vision.input.reasoning.supportedEfforts.has(AiReasoningEffort.Low)).toBe(true);

    const embedder = textInEmbeddingOut({ inputTokens: 512, dimensions: [256, 512], inputsPerCall: 64, normalize: true });
    expect([...embedder.output.modalities]).toEqual([AiOutputModality.Embeddings]);
    expect(embedder.input.inputsPerCall).toBe(64);
    expect(() => textInEmbeddingOut({ inputTokens: 512, dimensions: [] })).toThrow();
    expect(accepts(multimodalInEmbeddingOut({ modalities: [AiFileMedium.Image], inputTokens: 1, dimensions: [8] }), AiFileMedium.Image)).toBe(
      true,
    );

    const image = textInMediaOut({ modality: AiOutputModality.Image, contextTokens: 77 });
    expect(produces(image, AiOutputModality.Image)).toBe(true);
    expect(() => textInMediaOut({ modality: AiOutputModality.Text, contextTokens: 1 })).toThrow(/image, audio, video, decisions or rerank/);
    expect(() => textInMediaOut({ modality: AiOutputModality.Embeddings, contextTokens: 1 })).toThrow(/image, audio, video, decisions or rerank/);
  });
});

const chat = (overrides: Parameters<typeof textInTextOut>[0] = { contextTokens: 100_000, outputTokens: 8000 }) =>
  modelSettingsOf(textInTextOut(overrides));

const provider = (id = "p", extra: object = {}): AiProvider => AiProviderSchema.parse({ id, protocol: "x", ...extra });
const served = (id: string, extra: object = {}): AiProviderModel =>
  AiProviderModelSchema.parse({ providerId: "p", id, ...extra });

describe("catalogue entities", () => {
  test("a provider id is a slug", () => {
    for (const bad of ["", "Cloud", "-a", "a b", "a_b", "a:b"]) {
      expect(() => AiProviderSchema.parse({ id: bad, protocol: "x" })).toThrow(/must match/);
      expect(() => AiProviderModelSchema.parse({ providerId: bad, id: "m" })).toThrow(/must match/);
    }
    expect(provider("bedrock-eu").enabled).toBe(true);
  });

  test("a lab model is named and its settings complete on construction", () => {
    const base = { id: "m", labId: "lab", name: "M" };
    expect(() => AiLabModelSchema.parse({ ...base, settings: {} })).toThrow(/lab model 'm': missing/);
    expect(() => AiLabModelSchema.parse({ ...base, name: undefined, settings: chat() })).toThrow();
    expect(AiLabModelSchema.parse({ ...base, settings: chat() }).name).toBe("M");
  });

  test("defaults are bounded", () => {
    expect(() => AiModelDefaultsSchema.parse({ temperature: 2 })).toThrow();
    expect(() => AiModelDefaultsSchema.parse({ maxOutputTokens: 0 })).toThrow();
  });

  test("an address splits on the first colon only", () => {
    const parsed = parseProviderModel("bedrock-eu:eu.amazon.nova-2-lite-v1:0");
    expect(parsed.providerId).toBe("bedrock-eu");
    expect(parsed.id).toBe("eu.amazon.nova-2-lite-v1:0");
    expect(providerModelAddress(parseProviderModel("ollama:qwen3.5:4b"))).toBe("ollama:qwen3.5:4b");
    expect(() => parseProviderModel("no-colon")).toThrow(/is not <provider>:<model>/);
  });

  test("strict capabilities of incomplete settings name what is missing", () => {
    expect(() => strictCapabilities(AiModelSettingsSchema.parse({}))).toThrow(AiResolutionError);
    expect(() => strictCapabilities(AiModelSettingsSchema.parse({}))).toThrow(/missing/);
    expect(strictCapabilities(chat()).output.maxTokens).toBe(8000);
  });
});

describe("resolve", () => {
  const lab = AiLabModelSchema.parse({
    id: "lab-model",
    labId: "lab",
    name: "Lab model",
    settings: modelSettingsOf(
      multimodalInTextOut({
        modalities: [AiFileMedium.Image],
        contextTokens: 1000,
        outputTokens: 500,
        reasoning: reasoningFromEfforts([AiReasoningEffort.Low, AiReasoningEffort.High]),
      }),
      { defaults: AiModelDefaultsSchema.parse({ maxOutputTokens: 100 }) },
    ),
  });

  test("the later layer wins a number, in either direction", () => {
    const up = resolve(provider(), served("m", { labModelId: "lab-model", settings: { input: { maxTokens: 5000 } } }), lab);
    expect(up.capabilities.input.maxTokens).toBe(5000);
    const down = resolve(provider(), served("m", { labModelId: "lab-model", settings: { input: { maxTokens: 10 } } }), lab);
    expect(down.capabilities.input.maxTokens).toBe(10);
  });

  test("provider model_defaults sit between the lab and the provider model", () => {
    const withDefaults = provider("p", { modelDefaults: { input: { maxTokens: 300 } } });
    expect(resolve(withDefaults, served("m", { labModelId: "lab-model" }), lab).capabilities.input.maxTokens).toBe(300);
    const overridden = served("m", { labModelId: "lab-model", settings: { input: { maxTokens: 400 } } });
    expect(resolve(withDefaults, overridden, lab).capabilities.input.maxTokens).toBe(400);
  });

  test("sets may only narrow over a lab model", () => {
    const widened = served("m", {
      labModelId: "lab-model",
      settings: { input: { modalities: new Set([AiFileMedium.Text, AiFileMedium.Video]) } },
    });
    expect(() => resolve(provider(), widened, lab)).toThrow(/may only narrow 'modalities'; it adds \[video\]/);
    const narrowed = served("m", { labModelId: "lab-model", settings: { input: { modalities: new Set([AiFileMedium.Text]) } } });
    expect(resolve(provider(), narrowed, lab).capabilities.input.modalities.has(AiFileMedium.Image)).toBe(false);
  });

  test("with no lab model the layers must add up to complete settings, and may set any set", () => {
    expect(() => resolve(provider(), served("m"))).toThrow(/does not resolve to valid settings: missing/);
    const complete = served("m", { settings: chat() });
    expect(resolve(provider(), complete).capabilities.output.maxTokens).toBe(8000);
  });

  test("defaults: the later layer wins, and a call's own settings win over all", () => {
    const layered = served("m", {
      labModelId: "lab-model",
      settings: { defaults: { maxOutputTokens: 200, temperature: 0.5 } },
    });
    expect(resolve(provider(), layered, lab).defaults).toEqual({ maxOutputTokens: 200, temperature: 0.5 });
  });

  test.each([["minimal", "low"], ["medium", "high"], ["max", "high"]] as const)("default %s resolves to native %s", (choice, native) => {
    const model = served("m", { labModelId: "lab-model", settings: { defaults: { reasoning: choice } } });
    expect(resolve(provider(), model, lab).defaults.reasoning).toBe(native);
  });

  test("a default the model cannot honour is refused once, at resolve", () => {
    const tooBig = served("m", { labModelId: "lab-model", settings: { defaults: { maxOutputTokens: 501 } } });
    expect(() => resolve(provider(), tooBig, lab)).toThrow(/default the model cannot honour: max_output_tokens=501 above its 500/);
    const badEffort = served("m", { labModelId: "lab-model", settings: { defaults: { reasoning: "off" } } });
    expect(() => resolve(provider(), badEffort, lab)).toThrow(/reasoning=off, not one of \[high, low\]/);
    const noSampling = served("m", {
      settings: modelSettingsOf(textInTextOut({ contextTokens: 10, outputTokens: 10, sampling: false }), {
        defaults: AiModelDefaultsSchema.parse({ temperature: 0.1 }),
      }),
    });
    expect(() => resolve(provider(), noSampling)).toThrow(/takes no sampling settings/);
  });

  test("off is a fine default for a model that does not reason at all, and for an embedding model", () => {
    const plain = served("m", {
      settings: modelSettingsOf(textInTextOut({ contextTokens: 10, outputTokens: 10 }), {
        defaults: AiModelDefaultsSchema.parse({ reasoning: "off" }),
      }),
    });
    expect(() => resolve(provider(), plain)).not.toThrow();
    const embedder = served("e", {
      settings: modelSettingsOf(textInEmbeddingOut({ inputTokens: 10, dimensions: [8, 16] }), {
        defaults: AiModelDefaultsSchema.parse({ reasoning: "off", dimensions: 8 }),
      }),
    });
    expect(() => resolve(provider(), embedder)).not.toThrow();
    const wrong = served("e", {
      settings: modelSettingsOf(textInEmbeddingOut({ inputTokens: 10, dimensions: [8, 16] }), {
        defaults: AiModelDefaultsSchema.parse({ dimensions: 9 }),
      }),
    });
    expect(() => resolve(provider(), wrong)).toThrow(/dimensions=9, not one of \[8, 16\]/);
  });

  test("a model another provider serves, or a lab model not given, is refused", () => {
    expect(() => resolve(provider("other"), served("m", { settings: chat() }))).toThrow(/is not served by 'other'/);
    expect(() => resolve(provider(), served("m", { labModelId: "lab-model" }))).toThrow(/names lab model 'lab-model', not given/);
  });
});

describe("resolveAddress", () => {
  test("a resolved model carries the provider, the wire id and the merged settings", async () => {
    const catalogue = inMemory(SEED);
    const result = await resolveAddress(catalogue, "cloud-a:a.sonnet-v1:0");
    expect(isAiCallError(result)).toBe(false);
    if (isAiCallError(result)) {
      return;
    }
    expect(resolvedAddress(result)).toBe("cloud-a:a.sonnet-v1:0");
    expect(wireId(result)).toBe("a.sonnet-v1:0");
    expect(result.provider.id).toBe("cloud-a");
    expect(isResolvedModel(result)).toBe(true);
  });

  test("a lab model the row names but the catalogue lacks is unknown_lab_model", async () => {
    const catalogue = new InMemoryCatalogue({
      providers: [provider()],
      providerModels: [served("m", { labModelId: "ghost" })],
    });
    const result = await resolveAddress(catalogue, "p:m");
    expect(isAiCallError(result) && result.code).toBe("unknown_lab_model");
  });

  test("settings that do not add up are unresolvable_settings, and a listing leaves them out", async () => {
    const catalogue = new InMemoryCatalogue({
      providers: [provider()],
      providerModels: [served("bad"), served("good", { settings: chat() })],
    });
    const result = await resolveAddress(catalogue, "p:bad");
    expect(isAiCallError(result) && result.code).toBe("unresolvable_settings");
    expect((await listResolved(catalogue)).map(resolvedAddress)).toEqual(["p:good"]);
    expect((await listResolved(catalogue, { providerId: "other" })).length).toBe(0);
  });
});

describe("the catalogue contract", () => {
  test("the in-memory catalogue shows every behaviour", async () => {
    expect(await runCatalogueContract(inMemory)).toEqual([]);
  });

  test("a catalogue that breaks a rule is named by its check", async () => {
    const failures = await runCatalogueContract((seed) => {
      const real = inMemory(seed);
      return {
        provider: (id) => real.provider(id),
        providers: () => real.providers(),
        labModel: (id) => real.labModel(id),
        providerModels: (id) => real.providerModels(id),
        linksOf: (id) => real.linksOf(id),
        providerModel: async (wanted) => (await real.providerModel(wanted)) ?? (await real.providerModel(served("sonnet", { providerId: "cloud-b" }))),
      };
    });
    expect(failures.length).toBeGreaterThan(0);
    expect(failures.some((failure) => failure.startsWith("checkListingIsByProviderAndKind"))).toBe(true);
  });
});

describe("InMemoryCatalogue", () => {
  test("a provider model naming an unknown provider is refused", () => {
    expect(() => new InMemoryCatalogue({ providerModels: [served("m")] })).toThrow(/unknown provider/);
  });

  test("a lab model naming an unknown lab is refused once labs are given", () => {
    const lab = AiLabModelSchema.parse({ id: "m", labId: "ghost", name: "M", settings: chat() });
    expect(() => new InMemoryCatalogue({ labs: [{ id: "lab", name: "Lab" }], labModels: [lab] })).toThrow(/unknown lab 'ghost'/);
    expect(() => new InMemoryCatalogue({ labModels: [lab] })).not.toThrow();
  });

  const discovered = provider("disc", { modelSource: "discovered" });
  const discoveredModel = (id: string): AiProviderModel =>
    AiProviderModelSchema.parse({ providerId: "disc", id, settings: chat() });

  test("a discovered provider lists its models through its discoverer, cached for the ttl", async () => {
    const clock = new ManualClock();
    let asked = 0;
    const catalogue = new InMemoryCatalogue({
      providers: [discovered],
      discoverers: {
        disc: async () => {
          asked += 1;
          return [discoveredModel("a"), discoveredModel("b")];
        },
      },
      clock,
      ttlSeconds: 60,
    });
    expect((await catalogue.providerModels("disc")).map(providerModelAddress)).toEqual(["disc:a", "disc:b"]);
    await catalogue.providerModel(parseProviderModel("disc:a"));
    expect(asked).toBe(1);
    clock.advance(61);
    await catalogue.providerModels("disc");
    expect(asked).toBe(2);
  });

  test("concurrent lookups share one discovery", async () => {
    let asked = 0;
    const catalogue = new InMemoryCatalogue({
      providers: [discovered],
      discoverers: {
        disc: async () => {
          asked += 1;
          await Bun.sleep(5);
          return [discoveredModel("a")];
        },
      },
    });
    await Promise.all([catalogue.providerModels("disc"), catalogue.providerModels("disc"), catalogue.providerModels("disc")]);
    expect(asked).toBe(1);
  });

  test("concurrent lists share a discovery failure and discovery recovers after the cache interval", async () => {
    const clock = new ManualClock();
    const failure = new Error("provider unreachable");
    let attempts = 0;
    const catalogue = new InMemoryCatalogue({
      providers: [discovered],
      providerModels: [discoveredModel("configured")],
      discoverers: {
        disc: async () => {
          attempts += 1;
          if (attempts === 1) throw failure;
          return [discoveredModel("live")];
        },
      },
      clock,
      ttlSeconds: 60,
    });
    const listing = () => catalogue.providerModels("disc").then(rows => rows.map(row => row.id));
    expect(await Promise.all([listing(), listing()])).toEqual([["configured"], ["configured"]]);
    await expect(catalogue.providerModel(parseProviderModel("disc:live"))).rejects.toBe(failure);
    expect(attempts).toBe(1);

    clock.advance(60);
    expect(await listing()).toEqual(["live", "configured"]);
    expect(attempts).toBe(2);
  });

  test("a catalogued row wins over a discovered one, and a described one is asked last", async () => {
    const override = AiProviderModelSchema.parse({
      providerId: "disc",
      id: "a",
      settings: chat({ contextTokens: 5, outputTokens: 5 }),
    });
    const described: string[] = [];
    const catalogue = new InMemoryCatalogue({
      providers: [discovered],
      providerModels: [override],
      discoverers: { disc: async () => [discoveredModel("a"), discoveredModel("b")] },
      describers: {
        disc: (_provider, id) => {
          described.push(id);
          return id === "c" ? discoveredModel("c") : null;
        },
      },
    });
    expect((await catalogue.providerModel(parseProviderModel("disc:a")))?.settings.input.maxTokens).toBe(5);
    expect(described).toEqual([]);
    expect(await catalogue.providerModel(parseProviderModel("disc:b"))).not.toBeNull();
    expect(described).toEqual([]);
    expect((await catalogue.providerModel(parseProviderModel("disc:c")))?.id).toBe("c");
    expect(await catalogue.providerModel(parseProviderModel("disc:unknown"))).toBeNull();
    expect(described).toEqual(["c", "unknown"]);
  });

  test("only a discovered provider is asked to discover", async () => {
    let asked = 0;
    const catalogue = new InMemoryCatalogue({
      providers: [provider()],
      discoverers: {
        p: async () => {
          asked += 1;
          return [];
        },
      },
    });
    expect(await catalogue.providerModels("p")).toEqual([]);
    expect(asked).toBe(0);
  });

  test("the full capability schema is also a valid partial", () => {
    const strict = textInTextOut({ contextTokens: 10, outputTokens: 10 });
    expect(() => AiModelSettingsSchema.parse({ input: strict.input, output: strict.output })).not.toThrow();
    expect(AiModelCapabilitiesSchema.parse(strict).input.maxTokens).toBe(10);
  });
});
