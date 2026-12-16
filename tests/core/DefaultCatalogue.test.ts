import { expect, test } from "bun:test";
import { loadModelFiles } from "@agent-harness/core/models/File";
import { AiModelSource } from "@agent-harness/core/models/Catalogue";
import { defaultProviders } from "@agent-harness/core/bindings/Defaults";

test("the shipped providers are catalogued and use environment credential references", () => {
  const files = loadModelFiles();
  expect(files.warnings).toEqual([]);
  expect(files.providers.map((p) => [p.id, p.modelSource, p.credentialRef])).toEqual([
    ["deepseek", AiModelSource.Catalogued, "secret:env:DEEPSEEK_API_KEY"],
    ["openrouter", AiModelSource.Catalogued, "secret:env:OPENROUTER_API_KEY"],
    ["ollama", AiModelSource.Discovered, undefined],
    ["local", AiModelSource.Catalogued, undefined],
  ]);
});

test("missing model files do not enable implicit AWS providers or model discovery", () => {
  expect(defaultProviders({}, { providers: [], providersPath: null })).toEqual([]);
});
