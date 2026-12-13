import { describe, expect, test } from "bun:test";

import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { isAiCallError } from "@agent-harness/core/generation/Result";
import { InMemoryCatalogue, providerModelAddress, resolveRoutes } from "@agent-harness/core/models/Catalogue";
import type { RouteRequest } from "@agent-harness/core/models/Catalogue";
import { SEED } from "@agent-harness/core/models/CatalogueContract";
import { AiLabModelSchema, AiProviderModelSchema } from "@agent-harness/core/models/Cards";

// SEED: the card `sonnet` is offered by cloud-a (a.sonnet-v1:0) and cloud-b (sonnet); its other offerings are disabled or do not resolve
const labModels = [...(SEED.labModels ?? []), AiLabModelSchema.parse({ ...(SEED.labModels ?? [])[0], id: "haiku", name: "Haiku" })];
const providerModels = [...(SEED.providerModels ?? []), AiProviderModelSchema.parse({ providerId: "cloud-b", id: "haiku-b", labModelId: "haiku" })];
const catalogue = new InMemoryCatalogue({ ...SEED, labModels, providerModels });

async function addresses(request: RouteRequest): Promise<string[] | string> {
  const routes = await resolveRoutes(catalogue, request);
  return isAiCallError(routes) ? routes.code : routes.map((route) => providerModelAddress(route.model));
}

describe("a card and its provider preferences resolve to the ordered offerings", () => {
  test.each([
    ["every enabled offering in catalogue order", { model: "sonnet" }, ["cloud-a:a.sonnet-v1:0", "cloud-b:sonnet"]],
    ["only restricts", { model: "sonnet", provider: { only: ["cloud-b"] } }, ["cloud-b:sonnet"]],
    ["ignore excludes", { model: "sonnet", provider: { ignore: ["cloud-a"] } }, ["cloud-b:sonnet"]],
    ["order puts its providers first and keeps the rest in place", { model: "sonnet", provider: { order: ["cloud-b"] } }, ["cloud-b:sonnet", "cloud-a:a.sonnet-v1:0"]],
    ["allow_fallbacks false keeps the first only", { model: "sonnet", provider: { order: ["cloud-b"], allow_fallbacks: false } }, ["cloud-b:sonnet"]],
    ["the models list follows the first card's offerings", { model: "sonnet", models: ["haiku"], provider: { only: ["cloud-b"] } }, ["cloud-b:sonnet", "cloud-b:haiku-b"]],
    ["an address is one link", { model: "cloud-b:sonnet" }, ["cloud-b:sonnet"]],
  ] satisfies [string, RouteRequest, string[]][])("%s", async (_name, request, expected) => {
    expect(await addresses(request)).toEqual(expected);
  });

  test.each([
    ["a provider the card does not use", { model: "sonnet", provider: { only: ["nobody"] } }],
    ["a disabled provider", { model: "off:sonnet" }],
    ["a name the catalogue does not know", { model: "nothing" }],
  ] satisfies [string, RouteRequest][])("%s is no_route", async (_name, request) => {
    expect(await addresses(request)).toBe(AiErrorCode.NoRoute);
  });
});
