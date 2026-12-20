import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { bootHarness } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";
import { AnthropicConnectionSchema, GoogleConnectionSchema, OpenAiConnectionSchema, OpenRouterConnectionSchema } from "@agent-harness/plugin-providers/Connection";
import { bindingEntry } from "@agent-harness/plugin-providers/Entry";
import { registryCatalogue } from "@agent-harness/plugin-providers/Resolve";
import { modelEntry } from "@agent-harness/plugin-models/Entry";
import { AiProviderSchema, AiProviderModelSchema } from "@agent-harness/core/models/Catalogue";
import { GoogleBinding } from "@agent-harness/core/bindings/google/Binding";


describe("the connection of a provider row", () => {
  test.each([
    ["openai", OpenAiConnectionSchema, { base_url: "http://localhost:8000/v1", read_timeout: 600, attempts: 2, max_tokens_field: "max_tokens" }],
    ["openrouter", OpenRouterConnectionSchema, { referer: "https://app.test", title: "App", headers: { "x-a": "b" } }],
    ["anthropic", AnthropicConnectionSchema, { headers: { "anthropic-beta": "x" } }],
    ["google", GoogleConnectionSchema, {}],
  ])("%s takes its keys", (_name, schema, connection) => {
    expect(schema.safeParse(connection).success).toBe(true);
  });

  test.each([
    ["openai", OpenAiConnectionSchema, { baseUrl: "http://x" }],
    ["openai", OpenAiConnectionSchema, { max_tokens_field: "limit" }],
    ["openrouter", OpenRouterConnectionSchema, { api_key: "sk-x" }],
    ["anthropic", AnthropicConnectionSchema, { attempts: 0 }],
    ["google", GoogleConnectionSchema, { base_url: "not a url" }],
  ])("%s refuses %p", (_name, schema, connection) => {
    expect(schema.safeParse(connection).success).toBe(false);
  });
});


const ROOT = resolve(import.meta.dir, "..", "..");
const kernels: IKernel[] = [];
const dirs: string[] = [];

async function mountWith(userYaml: string, plugin: string): Promise<IKernel> {
  const dir = mkdtempSync(join(tmpdir(), "provider-plugin-"));
  dirs.push(dir);
  const user = join(dir, "models.user.yaml");
  writeFileSync(user, userYaml);
  const kernel = await bootHarness({ plugins: [] });
  kernels.push(kernel);
  await kernel.mount({
    id: "models",
    module: "@agent-harness/plugin-models/Catalogue",
    options: { labs: join(ROOT, "config", "model_labs.yaml"), providers: join(ROOT, "config", "model_providers.yaml"), user },
  });
  await kernel.mount({ id: "plugin", module: plugin });
  return kernel;
}

afterEach(async () => {
  await Promise.all(kernels.splice(0).map((kernel) => kernel.dispose()));
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

describe("the provider plugins", () => {
  test("the desktop registry catalogue refreshes exact configured identities and rebuilds on an explicit override", async () => {
    const kernel = await bootHarness({ plugins: [] });
    kernels.push(kernel);
    const provider = AiProviderSchema.parse({ id: "metadata-fixture", protocol: "gemini_generate_content", credentialRef: "secret:env:TEST_METADATA_FIXTURE" });
    let requests = 0;
    kernel.root.providers.register(provider.id, bindingEntry(provider, () => GoogleBinding.fromProvider(provider, {
      resolveSecret: async () => "fixture",
      fetch: async () => {
        requests++;
        return Response.json({ models: ["exact-v1", "unrelated"].map(id => ({ name: `models/${id}`, supportedGenerationMethods: ["generateContent"], outputTokenLimit: 32000 })) });
      },
    })), kernel.root);
    const model = AiProviderModelSchema.parse({ providerId: provider.id, id: "exact-v1" });
    const remove = kernel.root.models.register(`${provider.id}:${model.id}`, modelEntry(model), kernel.root);
    const catalogue = registryCatalogue(kernel.root);
    expect((await catalogue.providerModels(provider.id)).map(row => [row.id, row.settings.output.maxTokens])).toEqual([["exact-v1", 32000]]);
    expect(catalogue.metadataStatus?.(provider.id).data[0]?.limits.maxOutputTokens?.source.field).toBe("outputTokenLimit");
    remove();
    const override = AiProviderModelSchema.parse({ ...model, settings: { output: { maxTokens: 4000 } } });
    kernel.root.models.register(`${provider.id}:${model.id}`, modelEntry(override), kernel.root);
    expect((await catalogue.providerModel(model))?.settings.output.maxTokens).toBe(4000);
    expect(requests).toBe(2);
  });
  test.each([
    ["Openai", "openai", "local-llm", "{ base_url: \"http://localhost:8000/v1\" }"],
    ["Openrouter", "openrouter", "router", "{ title: \"App\" }"],
    ["Anthropic", "anthropic_messages", "claude-direct", "{}"],
    ["Google", "gemini_generate_content", "gemini-direct", "{}"],
    ["Local", "transcribe_cpp", "local-stt", "{}"],
  ])("%s serves a row of protocol %s", async (module, protocol, id, connection) => {
    const row = `providers:\n  - { id: ${id}, protocol: ${protocol}, connection: ${connection}, credential_ref: "secret:env:KEY_FOR_TEST" }\n`;
    const kernel = await mountWith(row, `@agent-harness/plugin-providers/${module}`);
    const entry = kernel.root.providers.get(id);
    expect(entry).toBeDefined();
    expect(typeof (entry as { factory?: unknown }).factory).toBe("function");
  });

  test("a row whose connection does not fit is not served: the plugin fails to mount", async () => {
    const row = `providers:\n  - { id: bad, protocol: openai, connection: { baseUrl: "http://x" } }\n`;
    const kernel = await mountWith(row, "@agent-harness/plugin-providers/Openai");
    expect(kernel.root.providers.get("bad")).toBeUndefined();
  });
});
