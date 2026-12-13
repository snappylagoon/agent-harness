import { describe, expect, test } from "bun:test";

import { bedrockUsage } from "@agent-harness/core/converters/bedrock";
import { usageFromChat } from "@agent-harness/core/converters/Usage";
import { usage as ollamaUsage } from "@agent-harness/core/bindings/ollama/Chat";
import { cacheHitRate } from "@agent-harness/core/generation/Result";
import type { AiUsage } from "@agent-harness/core/generation/Result";

const counts = (inputTokens: number, cacheReadTokens: number, cacheWriteTokens: number) => ({ inputTokens, cacheReadTokens, cacheWriteTokens });

describe("cacheHitRate: cacheRead / (input + cacheRead + cacheWrite)", () => {
  test.each([
    ["no input at all", counts(0, 0, 0), 0],
    ["a first call writes and reads nothing", counts(10, 0, 90), 0],
    ["a full read", counts(0, 100, 0), 1],
    ["a mix", counts(20, 60, 20), 0.6],
    ["a read with nothing uncached or written", counts(0, 5, 0), 1],
  ])("%s", (_name, usage, rate) => {
    expect(cacheHitRate(usage)).toBeCloseTo(rate);
  });
});

describe("usage parsed from a provider response", () => {
  const converseUsage = (raw: Record<string, unknown>): AiUsage => usageFromChat(bedrockUsage(raw)!);
  const parsed = (value: AiUsage | { code: string }): AiUsage => value as AiUsage;

  test.each([
    ["Converse with cache numbers", () => converseUsage({ inputTokens: 20, outputTokens: 5, cacheReadInputTokens: 60, cacheWriteInputTokens: 20 }), counts(20, 60, 20), 0.6],
    ["Converse without cache numbers", () => converseUsage({ inputTokens: 20, outputTokens: 5 }), counts(20, 0, 0), 0],
    ["Ollama with a reused prompt", () => ollamaUsage({ prompt_eval_count: 30, eval_count: 4, prompt_eval_cached_count: 70 }), counts(30, 70, 0), 0.7],
    ["Ollama with a prompt count and no cache count", () => ollamaUsage({ prompt_eval_count: 30, eval_count: 4 }), counts(30, 0, 0), 0],
    ["Ollama with a full hit that leaves the prompt count out", () => ollamaUsage({ eval_count: 4, prompt_eval_cached_count: 50 }), counts(0, 50, 0), 1],
  ])("%s", (_name, parse, expected, rate) => {
    const result = parsed(parse());
    expect(result).toMatchObject(expected);
    expect(cacheHitRate(result)).toBeCloseTo(rate);
  });
});
