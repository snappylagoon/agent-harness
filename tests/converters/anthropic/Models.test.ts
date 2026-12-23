import { describe, expect, test } from "bun:test";

import { anthropicConverter, anthropicProfile } from "@agent-harness/core/converters/anthropic/index";

describe("a direct Anthropic model id has the generation of the Bedrock one", () => {
  test.each([
    ["claude-sonnet-4-5-20250929", "budget", [4, 5]],
    ["claude-sonnet-4-5@20250929", "budget", [4, 5]],
    ["claude-haiku-4-5", "budget", [4, 5]],
    ["claude-opus-4-1-20250805", "budget", [4, 1]],
    ["claude-sonnet-4-6", "hybrid", [4, 6]],
    ["claude-opus-4-8", "adaptive", [4, 8]],
    ["claude-sonnet-5-5", "always", [5, 5]],
    ["claude-opus-5", "always", [5, 0]],
    ["claude-3-5-sonnet-20241022", "retired", [3, 5]],
    ["anthropic.claude-opus-4-6-v1:0", "hybrid", [4, 6]],
  ])("%s", (id, generation, version) => {
    expect(anthropicProfile(id)).toMatchObject({ generation, version });
  });

  test("anything else is not Claude", () => {
    expect(anthropicProfile("gpt-5")).toBeNull();
    expect(anthropicProfile("claude")).toBeNull();
  });
});

describe("supported_parameters follow what the converter really passes", () => {
  const supported = (id: string) => anthropicConverter.capabilities({ provider: "anthropic", id }).supportedParameters;

  test.each([
    ["claude-sonnet-4-5", ["temperature", "top_p", "top_k", "reasoning", "tools", "structured_outputs"], ["seed", "logprobs", "frequency_penalty", "min_p"]],
    ["claude-opus-4-8", ["reasoning", "reasoning_effort", "tools"], ["temperature", "top_p", "top_k"]],
    ["claude-3-5-sonnet-20241022", ["tools", "temperature"], ["reasoning", "include_reasoning"]],
    ["claude-future", ["tools", "response_format", "reasoning"], ["temperature"]],
  ])("%s", (id, has, lacks) => {
    has.forEach((name) => expect(supported(id).has(name)).toBe(true));
    lacks.forEach((name) => expect(supported(id).has(name)).toBe(false));
  });
});
