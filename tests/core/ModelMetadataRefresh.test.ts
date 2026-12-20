import { expect, test } from "bun:test";

import { ManualClock } from "@agent-harness/core/Clock";
import { AiProviderModelSchema, AiProviderSchema, InMemoryCatalogue } from "@agent-harness/core/models/Catalogue";
import { INITIAL_METADATA, MetadataEventKind, MetadataPhase, ModelMetadataCache, reduceMetadata } from "@agent-harness/core/models/Metadata";
import type { MetadataEvent, ModelMetadata } from "@agent-harness/core/models/Metadata";
import { buildClient } from "@agent-harness/core/bindings/index";
import { AiLabModelSchema } from "@agent-harness/core/models/Catalogue";

const provider = AiProviderSchema.parse({ id: "google", protocol: "gemini_generate_content" });
const metadata = (value = 32000, modelId = "exact-v1"): ModelMetadata => ({
  providerId: provider.id, modelId,
  limits: { maxOutputTokens: { value, source: { url: "https://example.test/models", field: "outputTokenLimit", providerId: provider.id, modelId, retrievedAt: "2026-12-20T03:30:00Z", scope: "model" } } },
});

test.each([
  ["success", { kind: MetadataEventKind.Succeeded, requestId: 1, data: [metadata()], nextAttemptAt: 100 }, MetadataPhase.Ready],
  ["failure", { kind: MetadataEventKind.Failed, requestId: 1, error: "unavailable", nextAttemptAt: 100 }, MetadataPhase.Failed],
  ["cancellation", { kind: MetadataEventKind.Cancelled, requestId: 1, nextAttemptAt: 100 }, MetadataPhase.Cancelled],
] as const)("refresh %s settles only its active request and rejects stale events", (_label, event, phase) => {
  const active = reduceMetadata(INITIAL_METADATA, { kind: MetadataEventKind.Started, requestId: 1 });
  expect(reduceMetadata(active, event).phase).toBe(phase);
  const newer = reduceMetadata(active, { kind: MetadataEventKind.Started, requestId: 2 });
  expect(reduceMetadata(newer, event as MetadataEvent)).toBe(newer);
  expect(reduceMetadata(INITIAL_METADATA, event)).toBe(INITIAL_METADATA);
});

test("automatic refresh is single-flight, exact-identity only and retains verified data through failure and retry", async () => {
  const clock = new ManualClock();
  const cache = new ModelMetadataCache(clock, 300);
  let calls = 0;
  const refresh = async () => { calls++; return [metadata(), metadata(999, "unrelated")]; };
  const [first, duplicate] = await Promise.all([cache.read(provider, new Set(["exact-v1"]), refresh), cache.read(provider, new Set(["exact-v1"]), refresh)]);
  expect(first).toBe(duplicate);
  expect(calls).toBe(1);
  expect(first.data.map(row => row.modelId)).toEqual(["exact-v1"]);
  clock.advance(300);
  const failed = await cache.read(provider, new Set(["exact-v1"]), async () => { throw new Error("do not expose provider payload"); });
  expect(failed.phase).toBe(MetadataPhase.Failed);
  expect(failed.data).toEqual(first.data);
  expect(failed.error).toBe("provider metadata unavailable");
  expect(await cache.read(provider, new Set(["exact-v1"]), refresh)).toBe(failed);
  clock.advance(300);
  const retried = await cache.read(provider, new Set(["exact-v1"]), async () => [metadata(64000)]);
  expect(retried.phase).toBe(MetadataPhase.Ready);
  expect(retried.data[0]?.limits.maxOutputTokens?.value).toBe(64000);
});

test.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])( "invalid advertised limit %s stays unknown", async value => {
  const cache = new ModelMetadataCache();
  const state = await cache.read(provider, new Set(["exact-v1"]), async () => [metadata(value)]);
  expect(state.data[0]?.limits.maxOutputTokens).toBeUndefined();
});

test("cancellation returns promptly and late completion cannot publish metadata", async () => {
  const cache = new ModelMetadataCache();
  let finish!: (value: readonly ModelMetadata[]) => void;
  const reading = cache.read(provider, new Set(["exact-v1"]), () => new Promise(resolve => { finish = resolve; }));
  await Promise.resolve();
  cache.cancel(provider.id);
  expect((await reading).phase).toBe(MetadataPhase.Cancelled);
  finish([metadata()]);
  await Promise.resolve();
  expect(cache.status(provider.id).data).toEqual([]);
});

test("deadline aborts a provider that never answers", async () => {
  const cache = new ModelMetadataCache(new ManualClock(), 300, 5);
  const state = await cache.read(provider, new Set(["exact-v1"]), () => new Promise(() => {}));
  expect(state.phase).toBe(MetadataPhase.Failed);
  expect(state.error).toBe("metadata refresh deadline exceeded");
});

test("disposing a catalogue snapshot cancels its pending refresh", async () => {
  const model = AiProviderModelSchema.parse({ providerId: provider.id, id: "exact-v1" });
  const catalogue = new InMemoryCatalogue({ providers: [provider], providerModels: [model], metadataRefreshers: { [provider.id]: () => new Promise(() => {}) } });
  const pending = catalogue.providerModel(model);
  catalogue.cancelMetadata();
  expect(await pending).toEqual(model);
  expect(catalogue.metadataStatus(provider.id).phase).toBe(MetadataPhase.Cancelled);
});

test.each([
  ["missing source", undefined],
  ["wrong identity", { ...metadata().limits.maxOutputTokens!.source, modelId: "alias" }],
  ["invalid date", { ...metadata().limits.maxOutputTokens!.source, retrievedAt: "yesterday" }],
] as const)("%s is ignored without losing valid sibling metadata", async (_label, source) => {
  const cache = new ModelMetadataCache();
  const good = metadata().limits.maxOutputTokens!;
  const state = await cache.read(provider, new Set(["exact-v1"]), async () => [{ ...metadata(), limits: { maxOutputTokens: { value: 32000, source }, maxPromptTokens: good } } as ModelMetadata]);
  expect(state.phase).toBe(MetadataPhase.Ready);
  expect(state.data[0]?.limits.maxOutputTokens).toBeUndefined();
  expect(state.data[0]?.limits.maxPromptTokens?.value).toBe(32000);
});

test.each([undefined, 8000] as const)("catalogue fills missing output but preserves configured override %s", async configured => {
  const model = AiProviderModelSchema.parse({ providerId: provider.id, id: "exact-v1", settings: { output: { maxTokens: configured }, defaults: { maxOutputTokens: 1000 } } });
  const catalogue = new InMemoryCatalogue({ providers: [provider], providerModels: [model], metadataRefreshers: { [provider.id]: async () => [metadata()] } });
  const found = await catalogue.providerModel(model);
  expect(found?.settings.output.maxTokens).toBe(configured ?? 32000);
  expect(found?.settings.defaults.maxOutputTokens).toBe(1000);
  expect((await catalogue.providerModels(provider.id)).map(row => row.id)).toEqual(["exact-v1"]);
  expect(catalogue.metadataStatus(provider.id).data[0]?.limits.maxOutputTokens?.source.field).toBe("outputTokenLimit");
});

test("top-route metadata remains inspectable without becoming a general execution limit", async () => {
  const model = AiProviderModelSchema.parse({ providerId: provider.id, id: "exact-v1" });
  const evidence = metadata();
  const catalogue = new InMemoryCatalogue({ providers: [provider], providerModels: [model], metadataRefreshers: { [provider.id]: async () => [{ ...evidence, limits: { maxOutputTokens: { ...evidence.limits.maxOutputTokens!, source: { ...evidence.limits.maxOutputTokens!.source, scope: "top_route" } } } }] } });
  expect((await catalogue.providerModel(model))?.settings.output.maxTokens).toBeUndefined();
  expect(catalogue.metadataStatus(provider.id).data[0]?.limits.maxOutputTokens?.value).toBe(32000);
});

test.each(["card", "provider_default"] as const)("refresh preserves the explicit %s output limit", async layer => {
  const card = AiLabModelSchema.parse({ id: "lab/exact-v1", labId: "lab", name: "Exact", settings: { input: { modalities: new Set(["text"]), maxTokens: 100000 }, output: { modalities: new Set(["text"]), maxTokens: 8000 } } });
  const configuredProvider = AiProviderSchema.parse({ ...provider, modelDefaults: layer === "provider_default" ? { output: { maxTokens: 4000 } } : {} });
  const model = AiProviderModelSchema.parse({ providerId: provider.id, id: "exact-v1", labModelId: card.id });
  const catalogue = new InMemoryCatalogue({ providers: [configuredProvider], providerModels: [model], labModels: [card], metadataRefreshers: { [provider.id]: async () => [metadata()] } });
  expect((await catalogue.providerModel(model))?.settings.output.maxTokens).toBeUndefined();
});

test("buildClient automatically refreshes configured exact Google identity without importing siblings", async () => {
  let requests = 0;
  const model = AiProviderModelSchema.parse({ providerId: provider.id, id: "exact-v1" });
  // The key-required binding uses a reference even though the fixture resolver never reaches a secret store.
  const keyedProvider = AiProviderSchema.parse({ ...provider, credentialRef: "secret:env:TEST_METADATA_FIXTURE" });
  const keyedClient = buildClient({ providers: [keyedProvider], providerModels: [model], deps: { fetch: async () => {
    requests++;
    return Response.json({ models: ["exact-v1", "unrelated"].map(id => ({ name: `models/${id}`, supportedGenerationMethods: ["generateContent"], inputTokenLimit: 100000, outputTokenLimit: 32000 })) });
  }, resolveSecret: async () => "fixture" } });
  const found = await keyedClient.catalogue.providerModel(model);
  expect([found?.maxPromptTokens, found?.settings.output.maxTokens, found?.settings.input.maxTokens]).toEqual([100000, 32000, undefined]);
  expect((await keyedClient.catalogue.providerModels(provider.id)).map(row => row.id)).toEqual(["exact-v1"]);
  expect(keyedClient.catalogue.metadataStatus?.(provider.id).phase).toBe(MetadataPhase.Ready);
  expect(requests).toBe(1);
});
