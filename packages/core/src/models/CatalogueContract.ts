/**
 * The behaviour every `IAiCatalogue` implementation must show, as plain checks.
 *
 * A registry that persists labs, models and providers proves itself by running these against its own implementation:
 * `const failures = await runCatalogueContract(make)`, where `make(seed)` returns a catalogue holding exactly the
 * seed's values. An empty list is a correct catalogue; each failure names the rule it broke. No test-runner import, so
 * the checks ship in the base package and run anywhere.
 */

import { isAiCallError } from "../generation/Result";
import { AiReasoningEffort } from "../generation/Settings";
import { AiFileMedium } from "../Media";
import { AiOutputModality, multimodalInTextOut, reasoningFromEfforts } from "./Capabilities";
import {
  AiLabModelSchema,
  AiLabSchema,
  AiModelDefaultsSchema,
  AiModelSettingsSchema,
  AiProviderModelSchema,
  AiProviderSchema,
  InMemoryCatalogue,
  listResolved,
  modelSettingsOf,
  parseProviderModel,
  providerModelAddress,
  resolveAddress,
  resolvedAddress,
  wireId,
} from "./Catalogue";
import type {
  AiLab,
  AiLabModel,
  AiProvider,
  AiProviderModel,
  AiResolvedModel,
  IAiCatalogue,
} from "./Catalogue";
import { AiErrorCode } from "../ErrorCodes";

export type AiCatalogueSeed = {
  readonly labs?: readonly AiLab[];
  readonly labModels?: readonly AiLabModel[];
  readonly providers?: readonly AiProvider[];
  readonly providerModels?: readonly AiProviderModel[];
};

export type CatalogueFactory = (seed: AiCatalogueSeed) => IAiCatalogue | Promise<IAiCatalogue>;

const LAB_MODEL = AiLabModelSchema.parse({
  id: "sonnet",
  labId: "lab",
  name: "Sonnet",
  settings: modelSettingsOf(
    multimodalInTextOut({
      modalities: [AiFileMedium.Image],
      limits: { image: { formats: ["image/png", "image/jpeg"], maxBytes: 5_000_000 } },
      contextTokens: 1_000_000,
      outputTokens: 64_000,
      reasoning: reasoningFromEfforts([AiReasoningEffort.Low, AiReasoningEffort.High]),
    }),
    { defaults: AiModelDefaultsSchema.parse({ maxOutputTokens: 4096 }) },
  ),
});

export const SEED: AiCatalogueSeed = {
  labs: [AiLabSchema.parse({ id: "lab", name: "Lab" })],
  labModels: [LAB_MODEL],
  providers: [
    AiProviderSchema.parse({ id: "cloud-a", protocol: "p" }),
    AiProviderSchema.parse({ id: "cloud-b", protocol: "p" }),
    AiProviderSchema.parse({ id: "off", protocol: "p", enabled: false }),
  ],
  providerModels: [
    AiProviderModelSchema.parse({
      providerId: "cloud-a",
      id: "a.sonnet-v1:0",
      labModelId: "sonnet",
      settings: AiModelSettingsSchema.parse({ input: { maxTokens: 200_000 } }),
    }),
    AiProviderModelSchema.parse({ providerId: "cloud-b", id: "sonnet", labModelId: "sonnet" }),
    AiProviderModelSchema.parse({ providerId: "cloud-b", id: "retired", labModelId: "sonnet", enabled: false }),
    AiProviderModelSchema.parse({
      providerId: "cloud-b",
      id: "widened",
      labModelId: "sonnet",
      settings: AiModelSettingsSchema.parse({
        input: { modalities: new Set([AiFileMedium.Text, AiFileMedium.Video]) },
      }),
    }),
    AiProviderModelSchema.parse({ providerId: "off", id: "sonnet", labModelId: "sonnet" }),
  ],
};

async function make(factory: CatalogueFactory): Promise<IAiCatalogue> {
  return factory(SEED);
}

async function resolved(catalogue: IAiCatalogue, address: string): Promise<AiResolvedModel | string> {
  const result = await resolveAddress(catalogue, address);
  return isAiCallError(result) ? `${address} did not resolve: ${result.code}: ${result.message}` : result;
}

export async function checkProviderOverrideNarrowsTheLabModel(factory: CatalogueFactory): Promise<string | null> {
  const found = await resolved(await make(factory), "cloud-a:a.sonnet-v1:0");
  if (typeof found === "string") {
    return found;
  }
  if (found.capabilities.input.maxTokens !== 200_000) {
    return "a provider override of the context window was not applied";
  }
  if (!found.capabilities.input.modalities.has(AiFileMedium.Image)) {
    return "a value the provider did not override was not inherited from the lab model";
  }
  if (found.defaults.maxOutputTokens !== 4096) {
    return "the lab model's defaults were not inherited";
  }
  return null;
}

export async function checkTwoProvidersServeOneLabModelDifferently(factory: CatalogueFactory): Promise<string | null> {
  const catalogue = await make(factory);
  const a = await resolved(catalogue, "cloud-a:a.sonnet-v1:0");
  const b = await resolved(catalogue, "cloud-b:sonnet");
  if (typeof a === "string" || typeof b === "string") {
    return typeof a === "string" ? a : String(b);
  }
  if (a.capabilities.input.maxTokens === b.capabilities.input.maxTokens) {
    return "one provider's override leaked into another provider's model";
  }
  return null;
}

export async function checkTheModelIdKeepsItsColons(factory: CatalogueFactory): Promise<string | null> {
  const found = await resolved(await make(factory), "cloud-a:a.sonnet-v1:0");
  if (typeof found === "string") {
    return found;
  }
  if (wireId(found) !== "a.sonnet-v1:0" || resolvedAddress(found) !== "cloud-a:a.sonnet-v1:0") {
    return `the address did not split on the first colon only: '${resolvedAddress(found)}'`;
  }
  return null;
}

export async function checkUnknownAndDisabledAreRefusedByName(factory: CatalogueFactory): Promise<string | null> {
  const catalogue = await make(factory);
  const expected: readonly (readonly [string, string])[] = [
    ["nowhere:sonnet", "unknown_provider"],
    ["cloud-b:missing", "unknown_model"],
    ["cloud-b:retired", "model_disabled"],
    ["off:sonnet", "provider_disabled"],
    ["no-colon", "malformed_address"],
  ];
  for (const [address, code] of expected) {
    const result = await resolveAddress(catalogue, address);
    if (!isAiCallError(result) || result.code !== code) {
      const got = isAiCallError(result) ? result.code : "a resolved model";
      return `${address} should be refused as ${code}, got ${got}`;
    }
  }
  return null;
}

export async function checkAProviderCannotWidenALabModel(factory: CatalogueFactory): Promise<string | null> {
  const result = await resolveAddress(await make(factory), "cloud-b:widened");
  if (!isAiCallError(result) || result.code !== AiErrorCode.UnresolvableSettings) {
    return "a provider override adding a medium the lab model lacks was accepted";
  }
  return null;
}

export async function checkListingIsByProviderAndKind(factory: CatalogueFactory): Promise<string | null> {
  const catalogue = await make(factory);
  const listed = new Set((await catalogue.providerModels("cloud-b")).map(providerModelAddress));
  const expectedListed = ["cloud-b:sonnet", "cloud-b:retired", "cloud-b:widened"];
  if (listed.size !== expectedListed.length || !expectedListed.every((address) => listed.has(address))) {
    return `providerModels('cloud-b') listed [${[...listed].sort().join(", ")}]`;
  }
  const text = (await listResolved(catalogue, { modality: AiOutputModality.Text })).map(resolvedAddress);
  const expectedText = ["cloud-a:a.sonnet-v1:0", "cloud-b:sonnet"];
  if (text.length !== expectedText.length || !expectedText.every((address) => text.includes(address))) {
    return `listResolved should hold only enabled, resolvable models, got [${[...text].sort().join(", ")}]`;
  }
  if ((await listResolved(catalogue, { modality: AiOutputModality.Embeddings })).length > 0) {
    return "listResolved(modality=embeddings) returned text models";
  }
  if ((await catalogue.providerModel(parseProviderModel("cloud-a:sonnet"))) !== null) {
    return "a model served by one provider was found under another";
  }
  return null;
}

export async function checkLinksOfListsEveryOfferingOfACard(factory: CatalogueFactory): Promise<string | null> {
  const catalogue = await make(factory);
  const links = (await catalogue.linksOf("sonnet")).map(providerModelAddress);
  const expected = ["cloud-a:a.sonnet-v1:0", "cloud-b:sonnet", "cloud-b:retired", "cloud-b:widened", "off:sonnet"];
  if (links.length !== expected.length || !expected.every((address) => links.includes(address))) {
    return `linksOf('sonnet') listed [${[...links].sort().join(", ")}]`;
  }
  if (links.indexOf("cloud-a:a.sonnet-v1:0") > links.indexOf("cloud-b:sonnet")) {
    return "linksOf lists the providers out of catalogue order";
  }
  return (await catalogue.linksOf("nothing")).length === 0 ? null : "linksOf('nothing') listed links";
}

function withLimits(maxBytes: number, formats?: readonly string[]): AiProviderModel {
  return AiProviderModelSchema.parse({
    providerId: "cloud-b",
    id: `limits-${maxBytes}`,
    labModelId: "sonnet",
    settings: AiModelSettingsSchema.parse({ input: { limits: { image: { maxBytes, ...(formats ? { formats } : {}) } } } }),
  });
}

export async function checkLimitsOnlyNarrowAcrossLayers(factory: CatalogueFactory): Promise<string | null> {
  const seed: AiCatalogueSeed = {
    ...SEED,
    providerModels: [
      ...(SEED.providerModels ?? []),
      withLimits(1_000_000),
      withLimits(9_000_000),
      withLimits(1_000, ["image/gif"]),
    ],
  };
  const catalogue = await factory(seed);
  const narrower = await resolved(catalogue, "cloud-b:limits-1000000");
  if (typeof narrower === "string") {
    return narrower;
  }
  const image = narrower.capabilities.input.limits.image;
  if (image?.maxBytes !== 1_000_000 || image.formats?.join(",") !== "image/png,image/jpeg") {
    return "a narrower provider limit was not applied over the lab model's formats";
  }
  for (const address of ["cloud-b:limits-9000000", "cloud-b:limits-1000"]) {
    const refused = await resolveAddress(catalogue, address);
    if (!isAiCallError(refused) || refused.code !== AiErrorCode.UnresolvableSettings) {
      return `${address} widened a modality limit and was accepted`;
    }
  }
  return null;
}

export async function checkAnExpiredLabModelStillResolvesFlagged(factory: CatalogueFactory): Promise<string | null> {
  const expiring = AiLabModelSchema.parse({ ...LAB_MODEL, id: "elder", expiresOn: "2026-06-30" });
  const seed: AiCatalogueSeed = {
    ...SEED,
    labModels: [...(SEED.labModels ?? []), expiring],
    providerModels: [
      ...(SEED.providerModels ?? []),
      AiProviderModelSchema.parse({ providerId: "cloud-b", id: "elder", labModelId: "elder" }),
    ],
  };
  const catalogue = await factory(seed);
  const before = await resolveAddress(catalogue, "cloud-b:elder", new Date("2026-06-30T23:59:59Z"));
  const after = await resolveAddress(catalogue, "cloud-b:elder", new Date("2026-07-01T00:00:00Z"));
  if (isAiCallError(before) || isAiCallError(after)) {
    return "a lab model past its expiresOn was refused; it should still resolve";
  }
  if (before.deprecated || !after.deprecated || after.expiresOn !== "2026-06-30") {
    return "expiresOn did not flag the model deprecated exactly after that day";
  }
  const plain = await resolved(catalogue, "cloud-b:sonnet");
  return typeof plain !== "string" && plain.deprecated ? "a model with no expiresOn was flagged deprecated" : null;
}

export const CHECKS: readonly (readonly [string, (factory: CatalogueFactory) => Promise<string | null>])[] = [
  ["checkProviderOverrideNarrowsTheLabModel", checkProviderOverrideNarrowsTheLabModel],
  ["checkTwoProvidersServeOneLabModelDifferently", checkTwoProvidersServeOneLabModelDifferently],
  ["checkTheModelIdKeepsItsColons", checkTheModelIdKeepsItsColons],
  ["checkUnknownAndDisabledAreRefusedByName", checkUnknownAndDisabledAreRefusedByName],
  ["checkAProviderCannotWidenALabModel", checkAProviderCannotWidenALabModel],
  ["checkListingIsByProviderAndKind", checkListingIsByProviderAndKind],
  ["checkLinksOfListsEveryOfferingOfACard", checkLinksOfListsEveryOfferingOfACard],
  ["checkLimitsOnlyNarrowAcrossLayers", checkLimitsOnlyNarrowAcrossLayers],
  ["checkAnExpiredLabModelStillResolvesFlagged", checkAnExpiredLabModelStillResolvesFlagged],
];

/** Every check against catalogues built by `make`; the failures, each prefixed by its check. */
export async function runCatalogueContract(factory: CatalogueFactory): Promise<string[]> {
  const failures: string[] = [];
  for (const [name, check] of CHECKS) {
    const failure = await check(factory);
    if (failure) {
      failures.push(`${name}: ${failure}`);
    }
  }
  return failures;
}

/** The reference implementation's factory, for the suite's own test. */
export function inMemory(seed: AiCatalogueSeed): InMemoryCatalogue {
  return new InMemoryCatalogue({
    providers: seed.providers,
    providerModels: seed.providerModels,
    labs: seed.labs,
    labModels: seed.labModels,
  });
}
