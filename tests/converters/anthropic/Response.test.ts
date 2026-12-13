import { describe, expect, test } from "bun:test";

import { ANTHROPIC_FINISH, anthropicConverter, anthropicUsage } from "@agent-harness/core/converters/anthropic/index";
import type { AnthropicResponse } from "@agent-harness/core/converters/anthropic/index";
import { FixtureFile, expectUsageArithmetic, expectValidResult, fixtureCases, hasFixture, readFixture } from "../Support";
import { fixturePath, golden, sequentialIds } from "../WireSupport";

const DIR = import.meta.dir;
const ctx = (model: string) => ({ model: { provider: "anthropic", id: model }, id: "gen-1", created: 1_700_000_000, ids: sequentialIds() });

describe("a Messages answer becomes a chat result (golden fixtures)", () => {
  test.each(fixtureCases("anthropic").filter((name) => hasFixture("anthropic", name, FixtureFile.ResponseProvider)))("%s", (name) => {
    const response = readFixture<AnthropicResponse>("anthropic", name, FixtureFile.ResponseProvider);
    const converted = anthropicConverter.fromProviderResponse(response, ctx("claude-x"));
    if (!converted.ok) {
      throw new Error(converted.error.body.error.message);
    }
    golden(fixturePath(DIR, name, FixtureFile.ResultOpenRouter), converted.value);
    expectValidResult(converted.value);
    expectUsageArithmetic(converted.value.usage as never);
  });

  test("an error body that stands for an answer is the mapped error", () => {
    const converted = anthropicConverter.fromProviderResponse({ type: "error", error: { type: "rate_limit_error", message: "slow down" } }, ctx("claude-x"));
    expect(converted).toMatchObject({ ok: false, error: { status: 429, retryable: true } });
  });
});

describe("usage: prompt_tokens counts what was read from and written to the cache", () => {
  test.each([
    ["no cache fields", { input_tokens: 10, output_tokens: 4 }, { prompt: 10, completion: 4, cached: undefined, written: undefined, reasoning: undefined }],
    ["cache read and write", { input_tokens: 20, cache_read_input_tokens: 60, cache_creation_input_tokens: 20, output_tokens: 9 }, { prompt: 100, completion: 9, cached: 60, written: 20, reasoning: undefined }],
    ["thinking tokens are named, not added", { input_tokens: 5, output_tokens: 40, output_tokens_details: { thinking_tokens: 25 } }, { prompt: 5, completion: 40, cached: undefined, written: undefined, reasoning: 25 }],
    ["null cache fields", { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: null, cache_creation_input_tokens: null }, { prompt: 1, completion: 1, cached: undefined, written: undefined, reasoning: undefined }],
  ])("%s", (_name, usage, want) => {
    const got = anthropicUsage(usage);
    expect(got.prompt_tokens).toBe(want.prompt);
    expect(got.completion_tokens).toBe(want.completion);
    expect(got.total_tokens).toBe(want.prompt + want.completion);
    expect(got.prompt_tokens_details?.cached_tokens).toBe(want.cached);
    expect(got.prompt_tokens_details?.cache_write_tokens).toBe(want.written);
    expect(got.completion_tokens_details?.reasoning_tokens).toBe(want.reasoning);
  });
});

describe("stop_reason -> finish_reason", () => {
  test.each([
    ["end_turn", "stop"],
    ["stop_sequence", "stop"],
    ["pause_turn", "stop"],
    ["tool_use", "tool_calls"],
    ["max_tokens", "length"],
    ["model_context_window_exceeded", "length"],
    ["refusal", "content_filter"],
  ])("%s is %s", (reason, finish) => {
    expect<string | undefined>(ANTHROPIC_FINISH[reason]).toBe(finish);
  });

  test("an unknown reason is an error finish, a missing one a stop", () => {
    const answer = (stop: string | null): AnthropicResponse => ({ id: "m", type: "message", role: "assistant", model: "c", content: [{ type: "text", text: "x" }], stop_reason: stop, usage: {} });
    const finishOf = (stop: string | null) => {
      const converted = anthropicConverter.fromProviderResponse(answer(stop), ctx("c"));
      return converted.ok ? converted.value.choices[0]?.finish_reason : undefined;
    };
    expect(finishOf("something_new")).toBe("error");
    expect(finishOf(null)).toBe("stop");
  });
});
