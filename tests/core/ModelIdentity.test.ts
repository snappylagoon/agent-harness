import { describe, expect, test } from "bun:test";

import { isAiCallError } from "@agent-harness/core/generation/Result";
import { AiProviderModelSchema } from "@agent-harness/core/models/Cards";
import { SEED, inMemory } from "@agent-harness/core/models/CatalogueContract";
import { resolveModelRequest } from "@agent-harness/core/models/Identity";
import type { ModelRequest } from "@agent-harness/core/models/Identity";
import { providerModelAddress } from "@agent-harness/core/models/Cards";

const catalogue = inMemory({
  ...SEED,
  providerModels: [
    ...SEED.providerModels!.filter((row) => row.id !== "widened"),
    AiProviderModelSchema.parse({ providerId: "cloud-b", id: "second", labModelId: "sonnet" }),
  ],
});
const outcome = async (request: ModelRequest): Promise<string> => {
  const result = await resolveModelRequest(catalogue, request);
  return isAiCallError(result) ? result.code : providerModelAddress(result.model);
};

describe("resolveModelRequest", () => {
  test.each<[string, ModelRequest, string]>([
    ["a card id, no preference: the first link in catalogue order", { model: "sonnet" }, "cloud-a:a.sonnet-v1:0"],
    ["provider.only restricts", { model: "sonnet", provider: { only: ["cloud-b"] } }, "cloud-b:sonnet"],
    ["provider.order prefers", { model: "sonnet", provider: { order: ["cloud-b", "cloud-a"] } }, "cloud-b:sonnet"],
    ["provider.order falls back to the rest", { model: "sonnet", provider: { order: ["nowhere"] } }, "cloud-a:a.sonnet-v1:0"],
    ["order with fallbacks off keeps only the listed", { model: "sonnet", provider: { order: ["nowhere"], allow_fallbacks: false } }, "unknown_provider"],
    ["only naming a provider that does not serve it", { model: "sonnet", provider: { only: ["nowhere"] } }, "unknown_provider"],
    ["the shorthand address", { model: "cloud-b:second" }, "cloud-b:second"],
    ["the shorthand keeps the colons of the wire id", { model: "cloud-a:a.sonnet-v1:0" }, "cloud-a:a.sonnet-v1:0"],
    ["an unknown card", { model: "vendor/none" }, "unknown_model"],
    ["a disabled link is the cause when it is the only one", { model: "sonnet", provider: { only: ["off"] } }, "provider_disabled"],
    ["a disabled link is skipped for a usable one", { model: "sonnet", provider: { order: ["off", "cloud-b"] } }, "cloud-b:sonnet"],
  ])("%s", async (_name, request, expected) => {
    expect(await outcome(request)).toBe(expected);
  });
});
