import { describe, expect, test } from "bun:test";

import { SEED } from "@agent-harness/core/models/CatalogueContract";
import { AiModelDefaultsSchema, AiModelSettingsSchema, AiProviderModelSchema, AiProviderSchema } from "@agent-harness/core/models/Cards";
import { parseModelFiles } from "@agent-harness/core/models/File";
import { mergePricing, resolve, resolveModelMetadata } from "@agent-harness/core/models/Resolve";
import { AiPricingSchema } from "@agent-harness/core/models/Pricing";

const card = SEED.labModels![0]!;
const provider = AiProviderSchema.parse({
  id: "cloud-a",
  protocol: "p",
  modelDefaults: AiModelSettingsSchema.parse({ defaults: AiModelDefaultsSchema.parse({ maxOutputTokens: 2000 }) }),
});

describe("raw YAML patch paths become canonical field sources", () => {
  const labs = { labs: [{ id: "lab", name: "Lab", models: [{
    id: "m", name: "M", context_length: 200000,
    architecture: { input_modalities: ["text"], output_modalities: ["text"] },
    top_provider: { max_completion_tokens: 8000 }, supported_parameters: ["max_tokens"],
    extensions: { caching: { cache_points: true, cache_min_tokens: 1024 } },
    pricing: { prompt: "0.000003", completion: "0.000015" },
  }] }] };
  const providers = { providers: [{ id: "p", protocol: "openai", model_defaults: { overrides: { defaults: { max_output_tokens: 2000 } } }, models: [{ id: "m", lab_model: "lab/m" }] }] };
  const cases: { list: "models" | "providers" | "links"; id: string; patch: Record<string, unknown>; path: string; source?: "model" | "provider_default" | "link" | "user" }[] = [
    { list: "models", id: "lab/m", patch: { context_length: 64000 }, path: "input.max_tokens" },
    { list: "models", id: "lab/m", patch: { top_provider: { max_completion_tokens: 4000 } }, path: "output.max_tokens" },
    { list: "providers", id: "p", patch: { model_defaults: { context_length: 48000 } }, path: "input.max_tokens" },
    { list: "providers", id: "p", patch: { model_defaults: { overrides: { defaults: { max_output_tokens: 1000 } } } }, path: "defaults.max_output_tokens" },
    { list: "links", id: "p:m", patch: { context_length: 32000 }, path: "input.max_tokens" },
    { list: "links", id: "p:m", patch: { max_prompt_tokens: 16000 }, path: "max_prompt_tokens" },
    { list: "links", id: "p:m", patch: { supported_parameters: ["max_tokens"] }, path: "input.parameters" },
    { list: "links", id: "p:m", patch: { overrides: { input: { cache_points: false } } }, path: "input.cache_points" },
    { list: "models", id: "lab/m", patch: { extensions: { caching: { cache_points: false } } }, path: "input.cache_points" },
    { list: "links", id: "p:m", patch: { pricing: { prompt: "0.000001" } }, path: "pricing.prompt" },
    { list: "models", id: "lab/m", patch: { architecture: { input_modalities: ["text"] } }, path: "input.max_tokens", source: "model" },
    { list: "models", id: "lab/m", patch: { architecture: { input_modalities: [{ type: "text", supported_inputs: { max_context_length: { value: 200000, unit: "token" } } }] } }, path: "input.max_tokens" },
    { list: "links", id: "p:m", patch: { max_completion_tokens: null }, path: "output.max_tokens", source: "model" },
  ];
  test.each(cases)("$list $path from $patch", ({ list, id, patch, path, source }) => {
    const files = parseModelFiles(
      { source: "labs.yaml", text: JSON.stringify(labs) },
      { source: "providers.yaml", text: JSON.stringify(providers) },
      { source: "user.yaml", text: JSON.stringify({ [list]: [{ id, ...patch }] }) },
    );
    const result = resolve(files.providers[0]!, files.providerModels[0]!, files.labModels[0]!, undefined, {
      model: files.patched.models.get("lab/m"), provider: files.patched.providers.get("p"), link: files.patched.links.get("p:m"),
    });
    expect(result.sources?.[path]).toBe(source ?? "user");
    if (path === "pricing.prompt") expect(result.sources?.["pricing.completion"]).toBe("model");
    if (path === "input.cache_points") expect(result.sources?.["input.cache_min_tokens"]).toBe("model");
  });
});

test("metadata can remain incomplete while execution still requires real limits", () => {
  const provider = AiProviderSchema.parse({ id: "p", protocol: "openai" });
  const model = AiProviderModelSchema.parse({ providerId: "p", id: "alias", maxPromptTokens: 1234 });
  const metadata = resolveModelMetadata(provider, model);
  expect([metadata.capabilities.input.maxTokens, metadata.capabilities.output.maxTokens, metadata.maxPromptTokens]).toEqual([undefined, undefined, 1234]);
  expect(() => resolve(provider, model)).toThrow("does not resolve to valid settings");
});
const link = AiProviderModelSchema.parse({
  providerId: "cloud-a",
  id: "a.sonnet",
  labModelId: card.id,
  discount: 0.1,
  settings: AiModelSettingsSchema.parse({ input: { maxTokens: 200_000 } }),
});

describe("resolve: where each field came from", () => {
  const plain = resolve(provider, link, card);
  test.each([
    ["input.parameters", "model"],
    ["input.limits.image.max_bytes", "model"],
    ["defaults.max_output_tokens", "provider_default"],
    ["input.max_tokens", "link"],
    ["discount", "link"],
  ])("%s comes from %s", (path, layer) => {
    expect<string | undefined>(plain.sources?.[path]).toBe(layer);
  });

  test.each([
    ["the link", { link: new Set(["input.max_tokens"]) }, "input.max_tokens"],
    ["the provider", { provider: new Set(["defaults"]) }, "defaults.max_output_tokens"],
    ["the card, by a parent path", { model: new Set(["input.limits"]) }, "input.limits.image.max_bytes"],
  ])("a user patch on %s is marked user", (_name, userFields, path) => {
    expect(resolve(provider, link, card, undefined, userFields).sources?.[path]).toBe("user");
  });

  test("a user patch on a layer that did not win the field leaves it alone", () => {
    expect(resolve(provider, link, card, undefined, { model: new Set(["input.max_tokens"]) }).sources?.["input.max_tokens"]).toBe("link");
  });

  test("provenance changes nothing else in the result", () => {
    const marked = resolve(provider, link, card, undefined, { link: new Set(["input", "discount"]) });
    const { sources: _a, ...rest } = plain;
    const { sources: _b, ...restMarked } = marked;
    expect(restMarked).toEqual(rest);
    expect(marked.capabilities).toEqual(plain.capabilities);
    expect(plain.capabilities.input.maxTokens).toBe(200_000);
  });
});

describe("shared catalogue pricing through the Harness wrapper", () => {
  const base = AiPricingSchema.parse({ prompt: "0.000000000000000000000001", completion: "0.000015",
    request: "0", discount: 0.1, overrides: [{ minPromptTokens: 100, utcStart: 2200, utcEnd: 200,
      utcDays: ["monday"], prompt: "0.000002" }] });
  const own = AiPricingSchema.parse({ prompt: "0", discount: 0 });
  const replacement = AiPricingSchema.parse({ overrides: [{ minPromptTokens: 0, completion: "0.000003" }] });
  test.each([
    ["unpriced", undefined, undefined, undefined],
    ["card only", base, undefined, base],
    ["offering only", undefined, own, own],
    ["empty offering overrides inherit", base, own, { ...base, prompt: "0", discount: 0 }],
    ["nonempty overrides replace", base, replacement, { ...base, overrides: replacement.overrides }],
  ] as const)("%s", (_label, cardPrice, linkPrice, expected) => {
    const before = structuredClone([cardPrice, linkPrice]);
    expect(mergePricing(cardPrice, linkPrice)).toEqual(expected);
    expect([cardPrice, linkPrice]).toEqual(before);
  });

  test.each(["card", "offering"] as const)("%s-only malformed decimals are rejected by the Harness validator", (layer) => {
    const malformed = { ...base, prompt: "1e-6" };
    expect(() => mergePricing(layer === "card" ? malformed : undefined,
      layer === "offering" ? malformed : undefined)).toThrow();
  });

  test("execution and metadata retain per-field price provenance and richer defaults", () => {
    const pricedCard = { ...card, pricing: base };
    const pricedLink = { ...link, pricing: own };
    const userFields = { link: new Set(["pricing.prompt"]) };
    const metadata = resolveModelMetadata(provider, pricedLink, pricedCard, userFields);
    const executed = resolve(provider, pricedLink, pricedCard, undefined, userFields);
    expect(executed.pricing).toEqual(metadata.pricing);
    expect(metadata.sources).toMatchObject({ pricing: "user", "pricing.prompt": "user",
      "pricing.completion": "model", "pricing.request": "model", "pricing.overrides": "model", "pricing.discount": "link" });
    expect(executed.defaults.maxOutputTokens).toBe(2000);
    expect(executed.capabilities.input.maxTokens).toBe(200_000);
    expect(executed.pricing?.overrides).toEqual(base.overrides);
    expect(pricedCard.pricing.prompt).toBe("0.000000000000000000000001");
    expect(pricedLink.pricing.overrides).toEqual([]);
  });
});
