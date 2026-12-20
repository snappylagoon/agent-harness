import { expect, test } from "bun:test";

import { AiClient } from "@agent-harness/core/Client";
import { OllamaBinding } from "@agent-harness/core/bindings/ollama/Binding";
import { AiProviderModelSchema, AiProviderSchema, InMemoryCatalogue, isResolvedModel, resolve } from "@agent-harness/core/models/Catalogue";
import { parseModelFiles } from "@agent-harness/core/models/File";
import { endpointsOf } from "@agent-harness/host/ModelApiShapes";
import { getModel, listModels, offeringOf } from "@agent-harness/host/methods/Models";
import type { IHost } from "@agent-harness/host";
import { toWire } from "@agent-harness/protocol/case/Case";
import { ModelOffering } from "@agent-harness/protocol/wire/Views";
import { fakeFetch } from "../bindings/Support";

test.each([32768, 96000, undefined])("configured prompt ceiling %p survives file, resolution, host and wire independently", (prompt) => {
  const files = parseModelFiles(
    { source: "labs.yaml", text: "labs: []" },
    { source: "providers.yaml", text: `providers:
  - id: local
    protocol: openai
    models:
      - id: exact-model
        context_length: 131072
        max_completion_tokens: 32768
        ${prompt === undefined ? "" : `max_prompt_tokens: ${prompt}`}
        overrides:
          input: { modalities: [text] }
          output: { modalities: [text] }
          defaults: { max_output_tokens: 1024 }
` },
  );
  const resolved = resolve(files.providers[0]!, files.providerModels[0]!);
  const offering = offeringOf(resolved, undefined);
  const wire = ModelOffering.parse(toWire(ModelOffering, offering));
  const endpoint = (endpointsOf(offering.address, [offering])["endpoints"] as Record<string, unknown>[])[0]!;
  expect([wire.max_prompt_tokens, endpoint["max_prompt_tokens"]]).toEqual([prompt ?? null, prompt ?? null]);
  expect([resolved.capabilities.input.maxTokens, resolved.capabilities.output.maxTokens, resolved.defaults.maxOutputTokens]).toEqual([131072, 32768, 1024]);
});

const hostOf = (catalogue: InMemoryCatalogue): IHost => ({
  client: new AiClient(catalogue, () => { throw new Error("listing must not generate"); }),
  kernel: { root: { models: { list: () => [] } } },
}) as unknown as IHost;

test("offering refresh evidence is exact-identity filtered and keeps source fields through the wire", async () => {
  const provider = AiProviderSchema.parse({ id: "local", protocol: "openai" });
  const model = AiProviderModelSchema.parse({ providerId: "local", id: "exact" });
  const catalogue = new InMemoryCatalogue({ providers: [provider], providerModels: [model] });
  catalogue.metadataStatus = () => ({ phase: "failed", requestId: 2, nextAttemptAt: 1234, error: "provider metadata unavailable", data: [
    { providerId: "local", modelId: "exact", limits: { maxOutputTokens: { value: 32768, source: { url: "https://example.test/models", field: "top_provider.max_completion_tokens", providerId: "local", modelId: "exact", retrievedAt: "2026-12-20T03:00:00.000Z", scope: "top_route" } } } },
    { providerId: "local", modelId: "other", limits: {} },
  ] });
  const offering = await getModel(hostOf(catalogue), { address: "local:exact" });
  const wire = ModelOffering.parse(toWire(ModelOffering, offering));
  expect(wire.metadata_refresh?.data).toEqual([{ provider_id: "local", model_id: "exact", limits: { max_output_tokens: { value: 32768, source: { url: "https://example.test/models", field: "top_provider.max_completion_tokens", provider_id: "local", model_id: "exact", retrieved_at: "2026-12-20T03:00:00.000Z", scope: "top_route" } } } }]);
  expect(offering.capabilities.output.maxTokens).toBeUndefined();
});

test("discovered Ollama identities stay listed with unknown output limits and still fail strict execution resolution", async () => {
  const provider = AiProviderSchema.parse({ id: "local", protocol: "ollama", modelSource: "discovered" });
  const { fetch } = fakeFetch(
    { json: { models: [{ name: "tiny:latest" }] } },
    { json: { capabilities: ["completion"], model_info: { "tiny.context_length": 131072 } } },
  );
  const binding = new OllamaBinding({ fetch });
  const host = hostOf(new InMemoryCatalogue({ providers: [provider], discoverers: { local: p => binding.discover(p) } }));
  const rows = await listModels(host);
  expect(rows.map(row => row.address)).toEqual(["local:tiny:latest"]);
  const row = rows[0]!;
  expect([row.maxPromptTokens, row.capabilities.output.maxTokens]).toEqual([null, undefined]);
  expect(row.resolutionError).toContain("max_tokens");
  expect(isResolvedModel(await host.client.resolve(row.address))).toBe(false);
  expect((await getModel(host, { address: row.address })).address).toBe(row.address);
});

test("model listing keeps configured and discovered offerings when a provider is unreachable", async () => {
  const providers = [
    AiProviderSchema.parse({ id: "offline", protocol: "openai", modelSource: "discovered" }),
    AiProviderSchema.parse({ id: "online", protocol: "openai", modelSource: "discovered" }),
  ];
  const host = hostOf(new InMemoryCatalogue({
    providers,
    providerModels: [AiProviderModelSchema.parse({ providerId: "offline", id: "configured" })],
    discoverers: {
      offline: async () => { throw new Error("connection refused"); },
      online: async () => [AiProviderModelSchema.parse({ providerId: "online", id: "discovered" })],
    },
  }));
  expect((await listModels(host)).map(row => row.address)).toEqual(["offline:configured", "online:discovered"]);
});

test.each(["local", "disabled", "missing"])("listing filters provider %s and respects enabled identities", async (providerId) => {
  const providers = [AiProviderSchema.parse({ id: "local", protocol: "openai" }), AiProviderSchema.parse({ id: "disabled", protocol: "openai", enabled: false })];
  const host = hostOf(new InMemoryCatalogue({ providers, providerModels: [
    AiProviderModelSchema.parse({ providerId: "local", id: "visible" }),
    AiProviderModelSchema.parse({ providerId: "local", id: "hidden", enabled: false }),
    AiProviderModelSchema.parse({ providerId: "disabled", id: "model" }),
  ] }));
  expect((await listModels(host, { providerId })).map(row => row.address)).toEqual(providerId === "local" ? ["local:visible"] : []);
});
