import { describe, expect, test } from "bun:test";

import { aiIconFor, iconOf, labsOfModelId } from "@agent-harness/app/features/models/AiIcons";
import type { AiIconManifest, AiIconQuery } from "@agent-harness/app/features/models/AiIcons";

// Which icon a provider, lab or model gets: the order of the rule, on a small manifest (no network, no files).

const manifest: AiIconManifest = {
  icons: {
    anthropic: { file: "anthropic.svg", source: "models.dev", sourceId: "anthropic", monochrome: true },
    xai: { file: "xai.svg", source: "models.dev", sourceId: "xai" },
    "amazon-bedrock": { file: "amazon-bedrock.svg", source: "models.dev", sourceId: "amazon-bedrock" },
    openrouter: { file: "openrouter.svg", source: "models.dev", sourceId: "openrouter" },
    qwen: { file: "qwen.svg", source: "openrouter", sourceId: "qwen" },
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
    ["an OpenRouter lab", { modelId: "openrouter:qwen/qwen3-max" }, "openrouter"],
    ["the lab of an OpenRouter id when the provider is unknown", { modelId: "acme:qwen/qwen3-max" }, "qwen"],
    ["the provider of a Bedrock id", { modelId: "bedrock-eu:eu.anthropic.claude-haiku-5-5" }, "amazon-bedrock"],
    ["the inner lab of a dotted id", { modelId: "acme-cloud:eu.anthropic.claude-haiku-5-5" }, "anthropic"],
    ["the provider before the lab", { provider: "openrouter", lab: "anthropic" }, "openrouter"],
    ["the lab when the provider has no icon", { provider: "nobody", lab: "anthropic" }, "anthropic"],
    ["an unknown provider", { provider: "nobody" }, null],
    ["a listed missing id", { lab: "sao10k" }, null],
    ["nothing", {}, null],
  ])("%s", (_name, query, key) => {
    expect(keyOf(query)).toBe(key);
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
    expect(iconOf(undefined, "a:b")).toEqual({ provider: null, lab: null, modelId: "a:b" });
  });
});
