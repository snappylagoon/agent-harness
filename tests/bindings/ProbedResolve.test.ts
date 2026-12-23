import { describe, expect, test } from "bun:test";

import { AnthropicAuth, AnthropicBinding } from "@agent-harness/core/bindings/anthropic/Binding";
import type { DiscoveredModelCache } from "@agent-harness/core/bindings/anthropic/Binding";
import { ManualClock } from "@agent-harness/core/Clock";
import { ConverterProtocol } from "@agent-harness/core/converters/Registry";
import { AiProviderSchema } from "@agent-harness/core/models/Catalogue";
import { resolve } from "@agent-harness/core/models/Resolve";

import { fakeFetch } from "./Support";

// A gateway provider as a profile writes it: the defaults list what every model takes.
const provider = AiProviderSchema.parse({
  id: "gw",
  protocol: ConverterProtocol.AnthropicMessages,
  credentialRef: "secret:gateway:x",
  connection: { base_url: "https://gw.test", auth: AnthropicAuth.Bearer },
  modelDefaults: {
    input: { maxTokens: 200000, parameters: new Set(["max_tokens", "stop", "tools", "tool_choice"]), modalities: new Set(["text", "image"]) },
    output: { maxTokens: 32000, modalities: new Set(["text"]), streaming: true },
  },
});

async function resolved(id: string, reasoning: "supported" | "ignored") {
  const modelsCache: DiscoveredModelCache = { read: () => [{ id, capabilities: { reasoning, tools: "supported", image: "supported" } }], write: () => {} };
  const live = fakeFetch({ json: { data: [{ id }], has_more: false } });
  const binding = AnthropicBinding.fromProvider(provider, { fetch: live.fetch, clock: new ManualClock(), resolveSecret: async () => "k", modelsCache });
  const [model] = await binding.discover(provider);
  return resolve(provider, model!, null).capabilities.input;
}

describe("a discovered model resolves with its provider's defaults", () => {
  test("a model probed as able to reason can think by budget, can be turned off, and keeps its tools", async () => {
    const input = await resolved("vendor-model-0043", "supported");
    expect([...(input.reasoning?.supportedEfforts ?? [])]).toEqual(["off", "low", "medium", "high"]);
    expect(input.reasoning?.supportsMaxTokens).toBe(true);
    expect([...(input.parameters ?? [])]).toEqual(expect.arrayContaining(["reasoning", "tools", "tool_choice"]));
  });

  test("a model whose probe shows thinking is ignored takes no reasoning and keeps its tools", async () => {
    const input = await resolved("vendor-model-0002", "ignored");
    expect(input.reasoning?.supportedEfforts.size).toBe(0);
    expect(input.parameters.has("reasoning")).toBe(false);
    expect([...(input.parameters ?? [])]).toEqual(expect.arrayContaining(["tools", "tool_choice"]));
  });
});
