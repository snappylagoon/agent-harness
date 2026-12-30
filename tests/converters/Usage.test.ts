import { describe, expect, test } from "bun:test";

import { normaliseUsage, usageFromChat, usageToChat } from "@agent-harness/core/converters/Usage";
import type { ProviderUsage } from "@agent-harness/core/converters/Usage";

import { expectUsageArithmetic } from "./Support";

const COUNTS = { inputTokens: 100, outputTokens: 40, cacheReadTokens: 30, cacheWriteTokens: 20 };

type Row = [name: string, usage: ProviderUsage, prompt: number, completion: number];

describe("normaliseUsage", () => {
  const rows: Row[] = [
    ["Anthropic and Bedrock: input leaves out the cache, so it is added", { ...COUNTS, inputExcludesCache: true, reasoningInCompletion: true }, 150, 40],
    ["OpenAI, Gemini and Ollama: input already holds the cache", { ...COUNTS, inputExcludesCache: false, reasoningInCompletion: true }, 100, 40],
    ["Uncached input with separate reasoning: both are added", { ...COUNTS, reasoningTokens: 15, inputExcludesCache: true, reasoningInCompletion: false }, 150, 55],
    ["Gemini: thought tokens are added to the completion", { ...COUNTS, reasoningTokens: 15, inputExcludesCache: false, reasoningInCompletion: false }, 100, 55],
  ];

  test.each(rows)("%s", (_name, usage, prompt, completion) => {
    const chat = normaliseUsage(usage);
    expect([chat.prompt_tokens, chat.completion_tokens, chat.total_tokens]).toEqual([prompt, completion, prompt + completion]);
    expect(chat.prompt_tokens_details).toEqual({ cached_tokens: 30, cache_write_tokens: 20 });
    expectUsageArithmetic(chat);
  });

  test("reasoning tokens and the cost are carried, and left out when the provider has none", () => {
    const full = normaliseUsage({ inputTokens: 1, outputTokens: 9, reasoningTokens: 4, cost: 0.5, inputExcludesCache: true, reasoningInCompletion: true });
    expect(full.completion_tokens_details).toEqual({ reasoning_tokens: 4 });
    expect(full.cost).toBe(0.5);
    const bare = normaliseUsage({ inputTokens: 1, outputTokens: 2, inputExcludesCache: true, reasoningInCompletion: true });
    expect(bare).toEqual({ prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 });
  });

  test.each([
    ["absent details", {}, { inputTokens: 5, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, units: [] }],
    ["explicit zero details and cost", { prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 0 }, cost: 0 }, { inputTokens: 5, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, cost: 0, units: [] }],
    ["nullable details and cost", { prompt_tokens_details: null, completion_tokens_details: { reasoning_tokens: null }, cost: null }, { inputTokens: 5, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, units: [] }],
  ] as const)("chat usage preserves %s", (_name, details, expected) => {
    expect(usageFromChat({ prompt_tokens: 5, completion_tokens: 0, total_tokens: 5, ...details })).toStrictEqual(expected);
  });

  test("inconsistent cache counts preserve the wire prompt and clamp only uncached input", () => {
    const chat = normaliseUsage({ inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4, inputExcludesCache: false, reasoningInCompletion: true });
    expect(chat).toStrictEqual({ prompt_tokens: 1, completion_tokens: 2, total_tokens: 3, prompt_tokens_details: { cached_tokens: 3, cache_write_tokens: 4 } });
    expect(usageFromChat(chat)).toStrictEqual({ inputTokens: 0, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4, units: [] });
  });

  test("core's usage is uncached input and goes back and forth without change", () => {
    const usage = { inputTokens: 100, outputTokens: 40, cacheReadTokens: 30, cacheWriteTokens: 20, units: [], reasoningTokens: 5, cost: 0.25 };
    expect(usageFromChat(usageToChat(usage))).toEqual(usage);
  });

  test.each([
    [0, true, 9],
    [4, false, 13],
  ] as const)("reasoning %i is preserved when included in completion: %s", (reasoningTokens, reasoningInCompletion, completion) => {
    const chat = normaliseUsage({ inputTokens: 1, outputTokens: 9, reasoningTokens, inputExcludesCache: true, reasoningInCompletion });
    expect(chat).toStrictEqual({ prompt_tokens: 1, completion_tokens: completion, total_tokens: 1 + completion, completion_tokens_details: { reasoning_tokens: reasoningTokens } });
  });
});
