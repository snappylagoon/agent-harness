import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { defaultClient } from "@agent-harness/core/bindings/Defaults";
import { EMBEDDINGS, describeModel } from "@agent-harness/core/bindings/bedrock/Describe";
import { isAiCallError } from "@agent-harness/core/generation/Result";
import { AiFileMedium } from "@agent-harness/core/Media";
import { AiParameter, supports, textLimits } from "@agent-harness/core/models/Capabilities";
import { InMemoryCatalogue, isResolvedModel, providerModelAddress, resolveAddress } from "@agent-harness/core/models/Catalogue";
import type { AiResolvedModel } from "@agent-harness/core/models/Catalogue";
import {
  MODEL_LABS_ENV,
  MODEL_PROVIDERS_ENV,
  addressOfKey,
  enabledProviderModels,
  loadModelFiles,
  modelFilePaths,
  parseModelFiles,
} from "@agent-harness/core/models/File";
import type { ModelFiles } from "@agent-harness/core/models/File";
import { priceUsage } from "@agent-harness/core/models/Pricing";

const ROOT = join(import.meta.dir, "..", "..");
const LABS = join(ROOT, "tests", "fixtures", "model-catalogue", "bedrock-model_labs.yaml");
const PROVIDERS = join(ROOT, "tests", "fixtures", "model-catalogue", "bedrock-model_providers.yaml");
const GOLDEN = join(import.meta.dir, "..", "fixtures", "model-catalogue", "golden-addresses.json");
const SNAPSHOT = join(import.meta.dir, "..", "fixtures", "model-catalogue", "migration-snapshot.json");

function bedrockFixture(): ModelFiles {
  return parseModelFiles(
    { text: readFileSync(LABS, "utf8"), source: LABS },
    { text: readFileSync(PROVIDERS, "utf8"), source: PROVIDERS },
  );
}

/** A value with its sets as sorted arrays and its undefined fields gone: comparable, and what the snapshot stores. */
function plain(value: unknown): unknown {
  if (value instanceof Set) {
    return [...value].map(plain).sort((a, b) => (String(a) < String(b) ? -1 : 1));
  }
  if (Array.isArray(value)) {
    return value.map(plain);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, entry]) => entry !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([key, entry]) => [key, plain(entry)]),
    );
  }
  return value;
}

function catalogueOf(files: ModelFiles): InMemoryCatalogue {
  return new InMemoryCatalogue({
    providers: files.providers,
    providerModels: enabledProviderModels(files),
    labs: files.labs,
    labModels: files.labModels,
  });
}

function fileWith(name: string, text: string): string {
  const path = join(mkdtempSync(join(tmpdir(), "models-")), name);
  writeFileSync(path, text);
  return path;
}

const CARD = `labs:
  - id: acme
    name: Acme
    models:
      - id: wiz
        name: Wiz
        context_length: 200000
        architecture: { input_modalities: [text, image, file], output_modalities: [text], tokenizer: Other }
        top_provider: { max_completion_tokens: 8000 }
        supported_parameters: [max_tokens, stop, tools, tool_choice, temperature, top_p]
        pricing: { prompt: "0.000003", completion: "0.000015", input_cache_read: "0.0000003" }
`;

function providers(rows: string): string {
  return `providers:\n${rows}`;
}

function refused(labs: string, providerRows: string): string {
  try {
    parseModelFiles({ text: labs, source: "labs.yaml" }, { text: providers(providerRows), source: "providers.yaml" });
  } catch (error) {
    return (error as Error).message;
  }
  return "";
}

const EU = `  - id: bedrock-eu
    protocol: bedrock_converse
    connection: { region: eu-west-1 }
`;

describe("the imported Bedrock catalogue fixture", () => {
  test("parse, with no warning, and list the seeded models by key", () => {
    const files = bedrockFixture();
    expect(files.warnings).toEqual([]);
    expect(files.providers.map((provider) => provider.id)).toEqual(["bedrock-eu", "bedrock-us", "bedrock-eu-north", "ollama"]);
    expect(files.providerModels.flatMap((model) => (model.key === undefined ? [] : [model.key]))).toEqual([
      "sonnet55", "haiku55", "opus55", "sonnet46", "haiku45", "grok47", "glm53", "kimik3",
      "titan2", "titanmm", "cohere3", "cohere3en", "cohere4",
      "qwen3coder", "glm5", "deepseek32",
    ]);
    expect(files.providers.find((provider) => provider.id === "bedrock-eu-north")?.connection).toEqual({ region: "eu-north-1" });
  });

  test("the migration: every address of the old models.yaml resolves to the very capabilities it had on main", async () => {
    const snapshot = JSON.parse(readFileSync(SNAPSHOT, "utf8")) as Record<string, { key: string; capabilities: unknown; defaults: unknown }>;
    const files = bedrockFixture();
    const catalogue = catalogueOf(files);
    expect(Object.keys(snapshot).length).toBe(10);
    for (const [address, before] of Object.entries(snapshot)) {
      const resolved = await resolveAddress(catalogue, address);
      expect(isResolvedModel(resolved)).toBe(true);
      if (isResolvedModel(resolved)) {
        expect(plain(resolved.capabilities)).toEqual(before.capabilities);
        expect(plain(resolved.defaults)).toEqual(before.defaults);
        expect(resolved.model.key).toBe(before.key);
      }
    }
  });

  test("golden: every shipped address resolves to the capabilities and defaults it had before the user layer (prices: see the Bedrock price list)", async () => {
    const golden = JSON.parse(readFileSync(GOLDEN, "utf8")) as Record<string, { key: string; capabilities: unknown; defaults: unknown }>;
    const files = bedrockFixture();
    const catalogue = catalogueOf(files);
    const addresses = files.providerModels.map((model) => providerModelAddress(model));
    expect(addresses.sort()).toEqual(Object.keys(golden).sort());
    for (const [address, before] of Object.entries(golden)) {
      const resolved = await resolveAddress(catalogue, address);
      expect(isResolvedModel(resolved)).toBe(true);
      if (isResolvedModel(resolved)) {
        expect(plain(resolved.capabilities)).toEqual(before.capabilities);
        expect(plain(resolved.defaults)).toEqual(before.defaults);
        expect(resolved.model.key).toBe(before.key);
      }
    }
  });

  test("only Anthropic Claude models turn the prefix cache points on by default", async () => {
    const files = bedrockFixture();
    const provider = files.providers.find((candidate) => candidate.id === "bedrock-eu")!;
    // a model with no card is described from its Bedrock id (the provider does this at run time)
    const described = ["eu.anthropic.claude-opus-4-8", "eu.anthropic.claude-sonnet-4-5-20250929-v1:0"].map((id) => describeModel(provider, id)!);
    const catalogue = new InMemoryCatalogue({
      providers: files.providers,
      providerModels: [...enabledProviderModels(files), ...described],
      labs: files.labs,
      labModels: files.labModels,
    });
    const rows: [string, boolean | undefined][] = [
      ["bedrock-eu:eu.anthropic.claude-haiku-5-5", true], // a card of the anthropic lab
      ["bedrock-eu:eu.anthropic.claude-opus-4-8", true], // no card: described from the Bedrock id
      ["bedrock-eu:eu.anthropic.claude-sonnet-4-5-20250929-v1:0", undefined], // Claude, but Bedrock's table does not list it: unknown, nothing built on it
      ["bedrock-eu:amazon.titan-embed-text-v2:0", undefined], // not Claude
    ];
    for (const [address, expected] of rows) {
      const resolved = await resolveAddress(catalogue, address);
      expect(isResolvedModel(resolved) ? resolved.capabilities.input.cachePrefixPointsDefault : "unresolved").toBe(expected);
    }
    // every shipped offering: on only when it is a Claude one
    for (const model of enabledProviderModels(bedrockFixture())) {
      const resolved = await resolveAddress(catalogue, providerModelAddress(model));
      const on = isResolvedModel(resolved) && resolved.capabilities.input.cachePrefixPointsDefault === true;
      expect([model.id, on]).toEqual([model.id, /anthropic\.claude-/.test(model.id)]);
    }
  });
  test("the embedding rows say what the live check measured, and are the figures Bedrock describes from the id", async () => {
    const catalogue = catalogueOf(bedrockFixture());
    const must = async (address: string): Promise<AiResolvedModel> => {
      const resolved = await resolveAddress(catalogue, address);
      if (!isResolvedModel(resolved)) {
        throw new Error(`${address} does not resolve`);
      }
      return resolved;
    };
    const titan = await must("bedrock-eu:amazon.titan-embed-text-v2:0");
    const multimodal = await must("bedrock-eu:amazon.titan-embed-image-v1");
    const cohere3 = await must("bedrock-eu:cohere.embed-multilingual-v3");
    const cohere4 = await must("bedrock-eu:eu.cohere.embed-v4:0");
    expect(textLimits(titan.capabilities)).toEqual({ maxContextLength: 8192, maxChars: 50_000 });
    expect(textLimits(multimodal.capabilities)).toEqual({ maxContextLength: 100 });
    expect(textLimits(cohere3.capabilities)).toEqual({ maxContextLength: 512, maxChars: 2048 });
    expect(cohere3.capabilities.input.inputsPerCall).toBe(96);
    expect(cohere4.capabilities.input.modalities).toEqual(new Set([AiFileMedium.Text]));
    expect(cohere4.capabilities.input.inputsPerCall).toBe(96);
    expect(titan.defaults.dimensions).toBe(1024);
    expect(cohere4.defaults.dimensions).toBe(1536);
    // one fact in two places must agree: the catalogue's rows and Describe's table of the families
    const described: Record<string, unknown> = {
      "bedrock-eu:amazon.titan-embed-text-v2:0": EMBEDDINGS["amazon.titan-embed-text-v2:0"],
      "bedrock-eu:amazon.titan-embed-image-v1": EMBEDDINGS["amazon.titan-embed-image-v1"],
      "bedrock-eu:cohere.embed-multilingual-v3": EMBEDDINGS["cohere.embed-multilingual-v3"],
      "bedrock-eu:eu.cohere.embed-v4:0": EMBEDDINGS["cohere.embed-v4:0"],
    };
    for (const [address, capabilities] of Object.entries(described)) {
      const resolved = await resolveAddress(catalogue, address);
      expect(isResolvedModel(resolved) ? plain(resolved.capabilities) : null).toEqual(plain(capabilities));
    }
  });

  // The Bedrock price list (USD per 1M tokens), from the AWS Price List API read 2026-12-12; eu./single-region ids at the regional
  // rate, global. ids at the global rate (see the comment on top of config/model_providers.yaml). One row per priced offering:
  // [address, input, output, cache read, 5-minute write, 1-hour write]; "-" is a price Bedrock does not list for it.
  const PRICE_LIST: [string, string, string, string, string, string][] = [
    ["bedrock-eu:eu.anthropic.claude-sonnet-5-5", "2.2", "11", "0.11", "2.75", "4.4"],
    ["bedrock-eu:eu.anthropic.claude-haiku-5-5", "0.11", "0.55", "0.011", "0.1375", "0.22"],
    ["bedrock-eu:eu.anthropic.claude-opus-5-5", "4.4", "22", "0.22", "5.5", "8.8"],
    ["bedrock-eu:eu.anthropic.claude-sonnet-4-6", "3.3", "16.5", "0.33", "4.125", "6.6"],
    ["bedrock-eu:eu.anthropic.claude-haiku-4-5-20251001-v1:0", "1.1", "5.5", "0.11", "1.375", "2.2"],
    ["bedrock-eu:global.xai.grok-4.7", "2", "6", "0.5", "-", "-"],
    ["bedrock-eu:global.moonshotai.kimi-k3", "3", "15", "0.3", "3.75", "-"],
    ["bedrock-eu:amazon.titan-embed-text-v2:0", "0.026004", "-", "-", "-", "-"],
    ["bedrock-eu:cohere.embed-multilingual-v3", "0.1", "-", "-", "-", "-"],
    ["bedrock-eu:cohere.embed-english-v3", "0.1", "-", "-", "-", "-"],
    ["bedrock-eu:eu.cohere.embed-v4:0", "0.12", "-", "-", "-", "-"],
    ["bedrock-us:qwen.qwen3-coder-next", "0.5", "1.2", "-", "-", "-"],
    ["bedrock-eu-north:zai.glm-5", "1.2", "3.84", "-", "-", "-"],
    ["bedrock-eu-north:deepseek.v3.2", "0.74", "2.22", "-", "-", "-"],
  ];
  // A shipped offering with no verified price stays unpriced (cost null), never free.
  const UNPRICED = ["bedrock-eu:global.zai.glm-5.3", "bedrock-eu:amazon.titan-embed-image-v1"];

  // a per-token price as USD per 1M tokens: the decimal point moves six places, nothing is rounded
  const perMillion = (perToken: string | undefined): string => {
    if (perToken === undefined) {
      return "-";
    }
    const [whole = "0", fraction = ""] = perToken.split(".");
    const padded = fraction.padEnd(6, "0");
    const dollars = `${whole}${padded.slice(0, 6)}`.replace(/^0+(?=\d)/, "");
    const cents = padded.slice(6).replace(/0+$/, "");
    return cents === "" ? dollars : `${dollars}.${cents}`;
  };

  test.each(PRICE_LIST)("the Bedrock price list: %s is input %s, output %s, cache read %s, write %s, 1h write %s USD per 1M tokens", async (address, input, output, read, write, write1h) => {
    const resolved = await resolveAddress(catalogueOf(bedrockFixture()), address);
    if (!isResolvedModel(resolved)) {
      throw new Error(`${address} does not resolve`);
    }
    const pricing = resolved.pricing;
    expect([
      perMillion(pricing?.prompt),
      perMillion(pricing?.completion),
      perMillion(pricing?.inputCacheRead),
      perMillion(pricing?.inputCacheWrite),
      perMillion(pricing?.inputCacheWrite1h),
    ]).toEqual([input, output, read, write, write1h]);
  });

  test("an offering with no verified price is unpriced, not free: its cost is null", async () => {
    const catalogue = catalogueOf(bedrockFixture());
    for (const address of UNPRICED) {
      const resolved = await resolveAddress(catalogue, address);
      if (!isResolvedModel(resolved)) {
        throw new Error(`${address} does not resolve`);
      }
      const priced = priceUsage(resolved.pricing, { inputTokens: 1000, outputTokens: 1000 }, { at: new Date("2026-12-12T00:00:00Z") });
      expect([address, priced.unpriced, priced.usd]).toEqual([address, true, null]);
    }
    const shippedPriced = new Set(PRICE_LIST.map(([address]) => address));
    for (const model of enabledProviderModels(bedrockFixture())) {
      const address = providerModelAddress(model);
      expect([address, shippedPriced.has(address) || UNPRICED.includes(address) || model.pricing !== undefined]).toEqual([address, true]);
    }
  });

  test("Haiku 5.5 on bedrock-eu: a small known usage costs exact dollars, and a prompt over 100,000 tokens pays the long-context rates", async () => {
    const resolved = await resolveAddress(catalogueOf(bedrockFixture()), "bedrock-eu:eu.anthropic.claude-haiku-5-5");
    if (!isResolvedModel(resolved)) {
      throw new Error("does not resolve");
    }
    const at = new Date("2026-12-12T00:00:00Z");
    // 10,000 input x 0.00000011 + 2,000 output x 0.00000055 + 50,000 cache read x 0.000000011 + 5,000 write x 0.0000001375
    // = 0.0011 + 0.0011 + 0.00055 + 0.0006875 = 0.0034375 (the case that printed $0.0000)
    const small = priceUsage(resolved.pricing, { inputTokens: 10_000, outputTokens: 2_000, cacheReadTokens: 50_000, cacheWriteTokens: 5_000 }, { at });
    expect([small.unpriced, small.usd]).toEqual([false, "0.0034375"]);
    // 1,000 input + 500 output: 0.00011 + 0.000275 = 0.000385
    expect(priceUsage(resolved.pricing, { inputTokens: 1_000, outputTokens: 500 }, { at }).usd).toBe("0.000385");
    // total prompt 100,001 > 100,000: input 100,001 x 0.00000055 + output 1,000 x 0.00000275 = 0.05500055 + 0.00275
    expect(priceUsage(resolved.pricing, { inputTokens: 100_001, outputTokens: 1_000 }, { at }).usd).toBe("0.05775055");
    // exactly 100,000 is not over the threshold: 100,000 x 0.00000011 + 1,000 x 0.00000055
    expect(priceUsage(resolved.pricing, { inputTokens: 100_000, outputTokens: 1_000 }, { at }).usd).toBe("0.01155");
  });
});

describe("the files are checked, strictly, and errors name the file and the row", () => {
  const offering = (extra: string): string =>
    `${EU}    models:\n      - { id: eu.acme.wiz, lab_model: acme/wiz, key: wiz${extra} }\n`;

  test("a field this catalogue does not know is an error naming the file and the row, so a typo never drops a setting", () => {
    expect(refused(CARD, offering(", sampeling: true"))).toMatch(/providers\.yaml: providers\[0\] \(bedrock-eu\)\.models\[0\] \(eu\.acme\.wiz\): .*sampeling/);
    expect(refused(CARD.replace("tokenizer: Other", "tokenizer: Other, tokenzier: x"), "")).toMatch(
      /labs\.yaml: labs\[0\] \(acme\)\.models\[0\] \(wiz\)\.architecture: .*tokenzier/,
    );
  });

  test("a lab_model that names no card is refused, with the cards there are", () => {
    expect(refused(CARD, offering("").replace("acme/wiz", "acme/ghost"))).toMatch(
      /providers\.yaml: providers\[0\] \(bedrock-eu\)\.models\[0\] \(eu\.acme\.wiz\): lab_model 'acme\/ghost' is not a card in labs\.yaml \(cards: acme\/wiz\)/,
    );
  });

  test("an offering that does not resolve to complete settings is refused at load, naming its address", () => {
    expect(refused(CARD, `${EU}    models:\n      - { id: eu.acme.bare, key: bare }\n`)).toMatch(
      /models\[0\] \(eu\.acme\.bare\): bedrock-eu:eu\.acme\.bare does not resolve to valid settings: missing/,
    );
  });

  test("a card that is not complete on its own is refused, whoever uses it", () => {
    const text = CARD.replace("        top_provider: { max_completion_tokens: 8000 }\n", "");
    expect(refused(text, "")).toMatch(/labs\.yaml: labs\[0\] \(acme\)\.models\[0\] \(wiz\): .*max_tokens/);
  });

  test("a key used twice, an address listed twice, a provider listed twice are refused", () => {
    const twice = `${EU}    models:\n      - { id: a, lab_model: acme/wiz, key: same }\n      - { id: b, lab_model: acme/wiz, key: same }\n`;
    expect(refused(CARD, twice)).toContain("the key 'same' is used twice");
    expect(refused(CARD, `${EU}    models:\n      - { id: a, lab_model: acme/wiz }\n      - { id: a, lab_model: acme/wiz }\n`)).toContain("bedrock-eu:a is listed twice");
    expect(refused(CARD, `${EU}${EU}`)).toContain("the provider 'bedrock-eu' is listed twice");
  });

  test("broken YAML, a key with a symbol, a non-positive limit are refused", () => {
    expect(refused("labs: [unclosed", "")).toContain("is not valid YAML");
    expect(refused(CARD, offering("").replace("key: wiz", "key: no-good"))).toContain("a key is 1 to 32 letters and digits");
    expect(refused(CARD.replace("200000", "0"), "")).toContain("context_length");
  });

  test("a disabled offering is not resolved: a row kept for later may be unfinished", () => {
    expect(refused(CARD, `${EU}    models:\n      - { id: eu.acme.bare, key: bare, enabled: false }\n`)).toBe("");
  });

  test("an unknown VALUE of an open enumeration is kept out and warned about, never fatal", () => {
    const labs = CARD.replace("[text, image, file]", "[text, image, hologram]")
      .replace("tools, tool_choice, temperature", "tools, tool_choice, telepathy, temperature")
      .replace("tokenizer: Other", "tokenizer: Brandnew");
    const files = parseModelFiles(
      { text: labs, source: "labs.yaml" },
      { text: providers(offering(", quantization: fp3")), source: "providers.yaml" },
    );
    expect(files.warnings.join("\n")).toContain("unknown input modality [hologram]");
    expect(files.warnings.join("\n")).toContain("unknown supported parameter(s) [telepathy]");
    expect(files.warnings.join("\n")).toContain("tokenizer 'Brandnew' is not one the standard lists");
    expect(files.warnings.join("\n")).toContain("quantization 'fp3' is not one the standard lists");
    expect(files.labModels[0]?.settings.input.modalities).toEqual(new Set([AiFileMedium.Text, AiFileMedium.Image]));
  });

  test("a pricing override with a condition this build does not know is skipped, with a warning", () => {
    const labs = CARD.replace(
      'pricing: { prompt: "0.000003", completion: "0.000015", input_cache_read: "0.0000003" }',
      'pricing: { prompt: "0.000003", completion: "0.000015", overrides: [{ min_prompt_tokens: 200000, prompt: "0.000006" }, { region: eu, prompt: "0.5" }] }',
    );
    const files = parseModelFiles({ text: labs, source: "labs.yaml" }, { text: providers(offering("")), source: "providers.yaml" });
    expect(files.warnings.join("\n")).toContain("1 pricing override(s)");
    expect(files.labModels[0]?.pricing?.overrides.length).toBe(1);
  });

  test("an effort the standard spells `none` is our `off`, and is listed exactly when reasoning is not mandatory", () => {
    const labs = CARD.replace("        supported_parameters:", "        reasoning: { mandatory: false, supported_efforts: [high, low, none], default_effort: low }\n        supported_parameters:");
    const files = parseModelFiles({ text: labs, source: "labs.yaml" }, { text: providers(offering("")), source: "providers.yaml" });
    expect(files.labModels[0]?.settings.input.reasoning?.supportedEfforts).toEqual(new Set(["high", "low", "off"]));
    expect(refused(labs.replace("mandatory: false", "mandatory: true"), "")).toMatch(/supported efforts include 'off' exactly when reasoning is not mandatory/);
  });
});

describe("typed descriptors", () => {
  const typed = (inputs: string, outputs = "[text]"): string => `labs:
  - id: acme
    name: Acme
    models:
      - id: m
        name: M
        context_length: 1000
        architecture: { input_modalities: ${inputs}, output_modalities: ${outputs} }
        top_provider: { max_completion_tokens: 100 }
`;

  test("an image descriptor gives formats and a size limit, and the text descriptor the characters", () => {
    const files = parseModelFiles(
      {
        text: typed(`[{ type: text, supported_inputs: { max_context_length: { value: 1000, unit: token }, max_prompt_length: { value: 4000, unit: character } } }, { type: image, supported_inputs: { formats: [image/png, image/jpeg], max_content_size_bytes: 5000000, max_items: 20 } }]`),
        source: "labs.yaml",
      },
      { text: "providers: []", source: "providers.yaml" },
    );
    const input = files.labModels[0]?.settings.input;
    expect(input?.maxTokens).toBe(1000);
    expect(input?.limits).toEqual({
      text: { maxChars: 4000 },
      image: { formats: ["image/png", "image/jpeg"], maxBytes: 5_000_000, maxItems: 20 },
    });
  });

  test("a window in the descriptor that disagrees with context_length is an error", () => {
    expect(() =>
      parseModelFiles(
        { text: typed(`[{ type: text, supported_inputs: { max_context_length: { value: 999, unit: token } } }]`), source: "labs.yaml" },
        { text: "providers: []", source: "providers.yaml" },
      ),
    ).toThrow(/differs from the text modality's max_context_length/);
  });

  test("an embeddings descriptor gives the dimensions as an enum with its default; a range is refused", () => {
    const embedding = (dims: string): string => `labs:
  - id: acme
    name: Acme
    models:
      - id: e
        name: E
        context_length: 512
        architecture:
          input_modalities: [text]
          output_modalities: [{ type: embeddings, supported_parameters: { dimensions: ${dims}, encoding_format: { type: enum, values: [float, base64] } } }]
`;
    const files = parseModelFiles(
      { text: embedding("{ type: enum, values: [256, 1024], default: 256 }"), source: "labs.yaml" },
      { text: "providers: []", source: "providers.yaml" },
    );
    expect(files.labModels[0]?.settings.output.dimensions).toEqual(new Set([256, 1024]));
    expect(files.labModels[0]?.settings.defaults.dimensions).toBe(256);
    expect(() =>
      parseModelFiles({ text: embedding("{ type: range, min: 1, max: 5 }"), source: "labs.yaml" }, { text: "providers: []", source: "providers.yaml" }),
    ).toThrow(/dimensions is an enum descriptor/);
  });
});

describe("one card, two providers", () => {
  const two = `${EU}    model_defaults: { overrides: { defaults: { max_output_tokens: 4000 } } }
    models:
      - id: eu.acme.wiz
        lab_model: acme/wiz
        key: wizeu
        context_length: 100000
        pricing: { prompt: "0.0000035" }
        discount: 0.1
        overrides: { input: { modalities: [text, image] } }
  - id: bedrock-us
    protocol: bedrock_converse
    connection: { region: us-east-1 }
    models:
      - { id: us.acme.wiz, lab_model: acme/wiz, key: wizus, max_completion_tokens: 4000, supported_parameters: [max_tokens, stop, tools] }
`;
  const files = parseModelFiles({ text: CARD, source: "labs.yaml" }, { text: providers(two), source: "providers.yaml" });
  const catalogue = catalogueOf(files);

  test("each serves it with its own context, narrowed modalities and prices", async () => {
    const eu = await resolveAddress(catalogue, "bedrock-eu:eu.acme.wiz");
    const us = await resolveAddress(catalogue, "bedrock-us:us.acme.wiz");
    if (!isResolvedModel(eu) || !isResolvedModel(us)) {
      throw new Error("does not resolve");
    }
    expect(eu.capabilities.input.maxTokens).toBe(100_000);
    expect(us.capabilities.input.maxTokens).toBe(200_000);
    expect(eu.capabilities.input.modalities).toEqual(new Set([AiFileMedium.Text, AiFileMedium.Image]));
    expect(us.capabilities.input.modalities).toEqual(new Set([AiFileMedium.Text, AiFileMedium.Image, AiFileMedium.File]));
    expect(supports(us.capabilities, AiParameter.Temperature)).toBe(false);
    expect(supports(eu.capabilities, AiParameter.Temperature)).toBe(true);
    expect(us.capabilities.output.maxTokens).toBe(4000);
    expect(eu.defaults.maxOutputTokens).toBe(4000);
    // the offering's prompt price replaces the card's key by key; the card's other prices stay; the offering's discount rides along
    expect(eu.pricing).toMatchObject({ prompt: "0.0000035", completion: "0.000015", inputCacheRead: "0.0000003" });
    expect(eu.discount).toBe(0.1);
    expect(us.pricing).toMatchObject({ prompt: "0.000003", completion: "0.000015" });
    expect(us.discount).toBeUndefined();
  });

  test("the cost of one call follows the offering: the same tokens cost differently on each, and a discount applies", async () => {
    const eu = await resolveAddress(catalogue, "bedrock-eu:eu.acme.wiz");
    const us = await resolveAddress(catalogue, "bedrock-us:us.acme.wiz");
    if (!isResolvedModel(eu) || !isResolvedModel(us)) {
      throw new Error("does not resolve");
    }
    const usage = { inputTokens: 1000, outputTokens: 100 };
    const at = new Date("2026-12-01T12:00:00Z");
    // eu: (1000 x 0.0000035 + 100 x 0.000015) x 0.9 = 0.005 x 0.9
    expect(priceUsage(eu.pricing, usage, { at, ...(eu.discount === undefined ? {} : { discount: eu.discount }) }).usd).toBe("0.0045");
    expect(priceUsage(us.pricing, usage, { at }).usd).toBe("0.0045");
  });

  test("a provider may only narrow: adding a modality the card lacks, or a parameter, is refused", () => {
    const labs = CARD.replace("[text, image, file]", "[text, image]");
    const row = (extra: string): string => `${EU}    models:\n      - { id: eu.acme.wiz, lab_model: acme/wiz${extra} }\n`;
    expect(refused(labs, row(", overrides: { input: { modalities: [text, image, audio] } }"))).toMatch(/a provider may only narrow 'modalities'; it adds \[audio\]/);
    expect(refused(CARD, row(", supported_parameters: [max_tokens, structured_outputs]"))).toMatch(/a provider may only narrow 'parameters'; it adds \[structured_outputs\]/);
    expect(refused(labs, row(", overrides: { input: { modalities: [text, image] } }"))).toBe("");
  });

  test("a field set both as an endpoint field and in overrides is refused", () => {
    expect(refused(CARD, `${EU}    models:\n      - { id: a, lab_model: acme/wiz, context_length: 10, overrides: { input: { max_tokens: 20 } } }\n`)).toContain(
      "overrides.input.max_tokens is set twice",
    );
  });

  test("an offering with no card is complete on its own", async () => {
    const own = `${EU}    models:
      - id: own.model
        key: own
        context_length: 50000
        max_completion_tokens: 2000
        supported_parameters: [max_tokens]
        overrides: { input: { modalities: [text] }, output: { modalities: [text] } }
`;
    const parsed = parseModelFiles({ text: CARD, source: "labs.yaml" }, { text: providers(own), source: "providers.yaml" });
    const resolved = await resolveAddress(catalogueOf(parsed), "bedrock-eu:own.model");
    expect(isResolvedModel(resolved) ? resolved.capabilities.output.maxTokens : null).toBe(2000);
    expect(addressOfKey(parsed, "own")).toBe("bedrock-eu:own.model");
    expect(() => addressOfKey(parsed, "nope")).toThrow(/no model with the key 'nope'/);
  });
});

describe("a discovered provider is supplied what its API does not declare", () => {
  test("model_defaults reach every model it serves", () => {
    const files = bedrockFixture();
    const ollama = files.providers.find((provider) => provider.id === "ollama");
    expect(ollama?.modelSource).toBe("discovered");
    expect(ollama?.modelDefaults.output.maxTokens).toBe(8192);
    expect(ollama?.modelDefaults.defaults.reasoning).toBe("off");
  });
});

describe("the files are found, and a client is built from them", () => {
  const address = "bedrock-eu:global.xai.grok-4.7";

  test("the paths come from the environment first, and a path that does not exist is an error, not a silent empty catalogue", () => {
    expect(modelFilePaths({ [MODEL_LABS_ENV]: LABS, [MODEL_PROVIDERS_ENV]: PROVIDERS })).toEqual({ labs: LABS, providers: PROVIDERS, user: null });
    expect(() => modelFilePaths({ [MODEL_LABS_ENV]: join(tmpdir(), "no-such-labs.yaml") })).toThrow(/does not exist/);
  });

  test("a model in the files resolves with the figures they give", async () => {
    const resolved = await defaultClient({ [MODEL_LABS_ENV]: LABS, [MODEL_PROVIDERS_ENV]: PROVIDERS }, {}).resolve(address);
    expect(isAiCallError(resolved)).toBe(false);
    if (!isAiCallError(resolved)) {
      expect(resolved.capabilities.input.maxTokens).toBe(500_000);
      expect(supports(resolved.capabilities, AiParameter.Temperature)).toBe(false);
    }
  });

  test("a model that is not in the files is unknown: nothing in the code lists it", async () => {
    const labs = fileWith("model_labs.yaml", "labs: []\n");
    const providersFile = fileWith("model_providers.yaml", providers(EU));
    const resolved = await defaultClient({ [MODEL_LABS_ENV]: labs, [MODEL_PROVIDERS_ENV]: providersFile }, {}).resolve(address);
    expect(isAiCallError(resolved) ? resolved.code : null).toBe("unknown_model");
  });

  test("`enabled: false` keeps the offering and leaves the model out", async () => {
    const labs = fileWith("model_labs.yaml", readFileSync(LABS, "utf8"));
    const providersFile = fileWith("model_providers.yaml", readFileSync(PROVIDERS, "utf8").replace("key: grok47,", "key: grok47, enabled: false,"));
    const resolved = await defaultClient({ [MODEL_LABS_ENV]: labs, [MODEL_PROVIDERS_ENV]: providersFile }, {}).resolve(address);
    expect(isAiCallError(resolved) ? resolved.code : null).toBe("unknown_model");
    expect(loadModelFiles({ [MODEL_LABS_ENV]: labs, [MODEL_PROVIDERS_ENV]: providersFile }).providerModels.some((model) => model.key === "grok47")).toBe(true);
  });

  test("a region listed in the providers file is a provider, so a model can be served from it", async () => {
    const providersFile = fileWith(
      "model_providers.yaml",
      "providers:\n  - id: bedrock-sa\n    protocol: bedrock_converse\n    connection: { region: sa-east-1 }\n    models:\n      - { id: vendor.model-1, lab_model: acme/wiz }\n",
    );
    const labs = fileWith("model_labs.yaml", CARD);
    const resolved = await defaultClient({ [MODEL_LABS_ENV]: labs, [MODEL_PROVIDERS_ENV]: providersFile }, {}).resolve("bedrock-sa:vendor.model-1");
    expect(isAiCallError(resolved)).toBe(false);
  });

  test("a Claude needs no offering: it resolves from its id, with the floor, with or without the files", async () => {
    const labs = fileWith("model_labs.yaml", "labs: []\n");
    const providersFile = fileWith("model_providers.yaml", providers(EU));
    const resolved = await defaultClient({ [MODEL_LABS_ENV]: labs, [MODEL_PROVIDERS_ENV]: providersFile }, {}).resolve("bedrock-eu:eu.anthropic.claude-sonnet-4-6");
    expect(isAiCallError(resolved)).toBe(false);
  });
});

describe("a text over the character limit is refused before the call", () => {
  test("Cohere v3 refuses a text over 2,048 characters, naming the limit", async () => {
    const client = defaultClient({ [MODEL_LABS_ENV]: LABS, [MODEL_PROVIDERS_ENV]: PROVIDERS }, {});
    const over = await client.embed("bedrock-eu:cohere.embed-multilingual-v3", "x".repeat(2049));
    expect(isAiCallError(over) ? [over.code, over.message] : null).toEqual([
      "unsupported_setting",
      "model 'bedrock-eu:cohere.embed-multilingual-v3' does not support: text 2049 characters (at most 2048)",
    ]);
  });
});

describe("no model is baked into the code", () => {
  test("none of the catalogue's non-Claude ids appears under packages/*/src: the files are the only place that lists them", () => {
    const root = join(import.meta.dir, "..", "..", "packages");
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((entry) => {
        const path = join(dir, entry);
        return statSync(path).isDirectory() ? walk(path) : path.endsWith(".ts") ? [path] : [];
      });
    const baked = ["xai.grok", "zai.glm", "moonshotai.kimi", "deepseek.v3", "qwen.qwen3-coder"];
    const offenders = readdirSync(root).flatMap((name) => walk(join(root, name, "src")))
      .filter((path) => baked.some((id) => readFileSync(path, "utf8").includes(id)))
      .map((path) => relative(root, path));
    expect(offenders).toEqual([]);
  }, 60_000);

  test("providerModelAddress is what the registry and the live suite key a model by", () => {
    expect(providerModelAddress(bedrockFixture().providerModels[0]!)).toBe("bedrock-eu:eu.anthropic.claude-sonnet-5-5");
  });
});
