import { describe, expect, test } from "bun:test";

import { aiIconFor, iconOf, labsOfModelId } from "@agent-harness/app/features/models/AiIcons";
import type { AiIconManifest, AiIconQuery } from "@agent-harness/app/features/models/AiIcons";


const manifest: AiIconManifest = {
  icons: {
    anthropic: { file: "anthropic.svg", source: "models.dev", sourceId: "anthropic", monochrome: true },
    xai: { file: "xai.svg", source: "models.dev", sourceId: "xai" },
    "amazon-bedrock": { file: "amazon-bedrock.svg", source: "models.dev", sourceId: "amazon-bedrock" },
    openrouter: { file: "openrouter.svg", source: "models.dev", sourceId: "openrouter" },
    antigravity: { file: "antigravity.svg", source: "hand-made", sourceId: "antigravity" },
    qwen: { file: "qwen.svg", source: "openrouter", sourceId: "qwen" },
    ...Object.fromEntries(["openai", "google", "google-vertex", "azure", "meta", "mistral", "deepseek", "zai", "moonshotai", "amazon", "cohere", "ollama"].map((id) => [id, { file: `${id}.svg`, source: "models.dev", sourceId: id }])),
  },
  aliases: { "x-ai": "xai", "bedrock-eu": "amazon-bedrock" },
  missing: ["sao10k"],
};
const keyOf = (query: AiIconQuery) => aiIconFor(query, manifest)?.key ?? null;

describe("aiIconFor", () => {
  test.each<[string, AiIconQuery, string | null]>([
    ["a direct provider", { provider: "anthropic" }, "anthropic"],
    ["an alias", { provider: "x-ai" }, "xai"],
    ["a tilde lab", { lab: "~anthropic" }, "anthropic"],
    ["a tilde lab with an alias", { lab: "~x-ai" }, "xai"],
    ["the lab of an OpenRouter id before its provider", { modelId: "openrouter:qwen/qwen3-max" }, "qwen"],
    ["the lab of an OpenRouter id when the provider is unknown", { modelId: "acme:qwen/qwen3-max" }, "qwen"],
    ["the maker of a Bedrock id before its provider", { modelId: "bedrock-eu:eu.anthropic.claude-haiku-5-5" }, "anthropic"],
    ["the inner lab of a dotted id", { modelId: "acme-cloud:eu.anthropic.claude-haiku-5-5" }, "anthropic"],
    ["the lab before the provider", { provider: "openrouter", lab: "anthropic" }, "anthropic"],
    ["the lab when the provider has no icon", { provider: "nobody", lab: "anthropic" }, "anthropic"],
    ["an unknown provider", { provider: "nobody" }, null],
    ["a listed missing id", { lab: "sao10k" }, null],
    ["nothing", {}, null],
    ["the harness claude_code", { provider: "claude_code" }, "anthropic"],
    ["the harness codex", { provider: "codex" }, "openai"],
    ["the harness grok", { provider: "grok" }, "xai"],
    ["the harness antigravity (own icon)", { provider: "antigravity" }, "antigravity"],
    ["the harness antigravity by modelId", { modelId: "antigravity" }, "antigravity"],
  ])("%s", (_name, query, key) => {
    expect(keyOf(query)).toBe(key);
  });

  test.each<[string, AiIconQuery, string | null]>([
    ["a provider row ignores the lab", { provider: "openrouter", lab: "anthropic", scope: "provider" }, "openrouter"],
    ["a provider row takes the provider of the address", { modelId: "bedrock-eu:eu.anthropic.claude-haiku-5-5", scope: "provider" }, "amazon-bedrock"],
    ["a provider row has no lab fallback", { lab: "anthropic", scope: "provider" }, null],
    ["a model row ignores the provider", { provider: "openrouter", lab: "anthropic", scope: "lab" }, "anthropic"],
    ["a model row has no provider fallback", { provider: "openrouter", modelId: "mystery-1", scope: "lab" }, null],
  ])("scope: %s", (_name, query, key) => {
    expect(keyOf(query)).toBe(key);
  });

  test.each<[string, string, string]>([
    ["bedrock-eu", "bedrock-eu", "amazon-bedrock"],
    ["bedrock-us", "bedrock-us", "amazon-bedrock"],
    ["bedrock-eu-north", "bedrock-eu-north", "amazon-bedrock"],
    ["bedrock", "bedrock", "amazon-bedrock"],
    ["vertex", "vertex", "google-vertex"],
    ["azure-openai", "azure-openai", "azure"],
    ["gemini", "gemini", "google"],
    ["ollama", "ollama", "ollama"],
    ["openrouter", "openrouter", "openrouter"],
    ["deepseek", "deepseek", "deepseek"],
  ])("a provider id alone: %s", (_name, provider, key) => {
    expect(keyOf({ provider, scope: "provider" })).toBe(key);
  });

  test.each<[string, string]>([
    ["bedrock-eu:eu.anthropic.claude-haiku-5-5", "anthropic"],
    ["bedrock-us:us.meta.llama3-3-70b-instruct-v1:0", "meta"],
    ["bedrock-eu:amazon.nova-pro-v1:0", "amazon"],
    ["bedrock-eu:mistral.mistral-large-2402-v1:0", "mistral"],
    ["bedrock-eu:eu.deepseek.r1-v1:0", "deepseek"],
    ["bedrock-eu:openai.gpt-oss-120b-1:0", "openai"],
    ["bedrock-eu:zai.glm-4.7", "zai"],
    ["bedrock-eu:qwen.qwen3-32b-v1:0", "qwen"],
    ["bedrock-eu:moonshot.kimi-k2-thinking", "moonshotai"],
    ["bedrock-eu:global.xai.grok-4.7", "xai"],
    ["bedrock-eu:cohere.command-r-v1:0", "cohere"],
    ["eu.anthropic.claude-haiku-5-5-v1:0", "anthropic"],
  ])("the lab of a wire id: %s", (modelId, key) => {
    expect(keyOf({ modelId, scope: "lab" })).toBe(key);
  });

  test.each<[string, string]>([
    ["claude-haiku-5-5", "anthropic"],
    ["gpt-5.1", "openai"],
    ["o3-mini", "openai"],
    ["gemini-2.5-pro", "google"],
    ["gemma-3", "google"],
    ["llama3.1-70b", "meta"],
    ["mixtral-8x7b", "mistral"],
    ["qwen3:8b", "qwen"],
    ["ollama:qwen3:8b", "qwen"],
    ["deepseek-r1", "deepseek"],
    ["glm-4.6", "zai"],
    ["kimi-k2", "moonshotai"],
    ["grok-4", "xai"],
    ["titan-text", "amazon"],
    ["command-r-plus", "cohere"],
  ])("a model name alone: %s", (modelId, key) => {
    expect(keyOf({ modelId, scope: "lab" })).toBe(key);
  });

  test.each<[string, string]>([
    ["~anthropic/claude-opus-latest", "anthropic"],
    ["openrouter:~openai/gpt-5-latest", "openai"],
    ["openrouter:x-ai/grok-4", "xai"],
    ["moonshotai/kimi-k2", "moonshotai"],
    ["meta-llama/llama-4", "meta"],
  ])("an OpenRouter id: %s", (modelId, key) => {
    expect(keyOf({ modelId, scope: "lab" })).toBe(key);
  });

  test("carries the file and the monochrome flag", () => {
    expect(aiIconFor({ provider: "anthropic" }, manifest)).toEqual({ key: "anthropic", file: "anthropic.svg", monochrome: true });
    expect(aiIconFor({ provider: "xai" }, manifest)?.monochrome).toBe(false);
  });
});

describe("labsOfModelId", () => {
  test.each([
    ["anthropic/claude-x", ["anthropic"]],
    ["eu.anthropic.claude-haiku-5-5", ["anthropic"]],
    ["us.meta.llama3", ["meta"]],
    ["claude-haiku-5-5", []],
  ])("%s", (id, labs) => {
    expect(labsOfModelId(id)).toEqual(labs);
  });
});

describe("iconOf", () => {
  test("a row without ids still carries its address", () => {
    expect(iconOf(undefined, "a:b")).toEqual({ provider: null, lab: null, family: null, modelId: "a:b" });
  });

  test.each([
    ["a gateway model named for another lab", "Gemini 4 Carbon", "google"],
    ["a gateway model named for the same lab", "Claude Opus 5", "anthropic"],
    ["a gateway model with a GPT name", "GPT-4o", "openai"],
  ])("an opaque id: %s is found by its name", (_label, name, expected) => {
    const query = iconOf({ providerId: "outsystems-gateway", name }, "outsystems-gateway:claude-custom-0043");
    expect(keyOf({ ...query, scope: "lab" })).toBe(expected);
  });
});
