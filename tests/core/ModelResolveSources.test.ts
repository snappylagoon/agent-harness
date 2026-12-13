import { describe, expect, test } from "bun:test";

import { SEED } from "@agent-harness/core/models/CatalogueContract";
import { AiModelDefaultsSchema, AiModelSettingsSchema, AiProviderModelSchema, AiProviderSchema } from "@agent-harness/core/models/Cards";
import { resolve } from "@agent-harness/core/models/Resolve";

const card = SEED.labModels![0]!;
const provider = AiProviderSchema.parse({
  id: "cloud-a",
  protocol: "p",
  modelDefaults: AiModelSettingsSchema.parse({ defaults: AiModelDefaultsSchema.parse({ maxOutputTokens: 2000 }) }),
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
