import { describe, expect, test } from "bun:test";
import { GEMINI_FINISH, geminiConverter, geminiUsage } from "@agent-harness/core/converters/gemini/index";
import type { GeminiResponse } from "@agent-harness/core/converters/gemini/index";

import { FixtureFile, expectUsageArithmetic, expectValidError, expectValidResult, fixtureCases, hasFixture, readFixture } from "../Support";
import { fixturePath, golden, sequentialIds } from "../WireSupport";

const DIR = import.meta.dir;
const ctx = (singleToolCall = false) => ({ model: { provider: "google", id: "gemini-x" }, id: "gen-1", created: 1_700_000_000, ids: sequentialIds(), singleToolCall });

describe("a generateContent answer becomes a chat result (golden fixtures)", () => {
  test.each(fixtureCases("gemini").filter((name) => hasFixture("gemini", name, FixtureFile.ResponseProvider)))("%s", (name) => {
    const converted = geminiConverter.fromProviderResponse(readFixture<GeminiResponse>("gemini", name, FixtureFile.ResponseProvider), ctx());
    if (!converted.ok) {
      throw new Error(converted.error.body.error.message);
    }
    golden(fixturePath(DIR, name, FixtureFile.ResultOpenRouter), converted.value);
    expectValidResult(converted.value);
    expectUsageArithmetic(converted.value.usage as never);
  });

  test("parallel_tool_calls false keeps the first function call only", () => {
    const converted = geminiConverter.fromProviderResponse(readFixture<GeminiResponse>("gemini", "thinking_tools", FixtureFile.ResponseProvider), ctx(true));
    expect(converted.ok && converted.value.choices[0]?.message.tool_calls?.map((call) => call.function.arguments)).toEqual(['{"city":"Lisbon"}']);
  });
});

describe("a blocked or empty answer", () => {
  test.each([
    ["a blocked prompt is the caller's 400", { promptFeedback: { blockReason: "SAFETY" } }, 400, "content_policy_violation"],
    ["an answer with no candidate and no reason is a 502", {}, 502, "server"],
    ["an error body that stands for an answer is mapped", { error: { code: 429, message: "slow", status: "RESOURCE_EXHAUSTED" } }, 429, "rate_limit_exceeded"],
  ])("%s", (_name, answer, status, errorType) => {
    const converted = geminiConverter.fromProviderResponse(answer as GeminiResponse, ctx());
    expect(converted).toMatchObject({ ok: false, error: { status, body: { error: { metadata: { error_type: errorType } } } } });
  });
});

describe("usage: thought tokens are added to the completion, cached tokens stay inside the prompt", () => {
  test.each([
    ["plain", { promptTokenCount: 10, candidatesTokenCount: 4 }, { prompt: 10, completion: 4, cached: undefined, reasoning: undefined }],
    ["cached prompt", { promptTokenCount: 100, cachedContentTokenCount: 60, candidatesTokenCount: 9 }, { prompt: 100, completion: 9, cached: 60, reasoning: undefined }],
    ["thoughts", { promptTokenCount: 5, candidatesTokenCount: 15, thoughtsTokenCount: 25 }, { prompt: 5, completion: 40, cached: undefined, reasoning: 25 }],
    ["tool-use prompt tokens join the prompt", { promptTokenCount: 5, toolUsePromptTokenCount: 7, candidatesTokenCount: 1 }, { prompt: 12, completion: 1, cached: undefined, reasoning: undefined }],
    ["the provider's total is not trusted", { promptTokenCount: 5, candidatesTokenCount: 5, totalTokenCount: 999 }, { prompt: 5, completion: 5, cached: undefined, reasoning: undefined }],
  ])("%s", (_name, usage, want) => {
    const got = geminiUsage(usage);
    expect(got.prompt_tokens).toBe(want.prompt);
    expect(got.completion_tokens).toBe(want.completion);
    expect(got.total_tokens).toBe(want.prompt + want.completion);
    expect(got.prompt_tokens_details?.cached_tokens).toBe(want.cached);
    expect(got.completion_tokens_details?.reasoning_tokens).toBe(want.reasoning);
  });
});

describe("finishReason -> finish_reason", () => {
  const finishOf = (reason: string | undefined, withCall: boolean) => {
    const parts = withCall ? [{ functionCall: { name: "f", args: {} } }] : [{ text: "x" }];
    const converted = geminiConverter.fromProviderResponse({ candidates: [{ content: { parts }, ...(reason === undefined ? {} : { finishReason: reason }) }] }, ctx());
    return converted.ok ? converted.value.choices[0]?.finish_reason : undefined;
  };

  test.each([
    ["STOP", false, "stop"],
    ["STOP", true, "tool_calls"],
    ["MAX_TOKENS", false, "length"],
    ["SAFETY", false, "content_filter"],
    ["RECITATION", false, "content_filter"],
    ["BLOCKLIST", false, "content_filter"],
    ["PROHIBITED_CONTENT", false, "content_filter"],
    ["SPII", false, "content_filter"],
    ["IMAGE_SAFETY", false, "content_filter"],
    ["MALFORMED_FUNCTION_CALL", false, "error"],
    ["MISSING_THOUGHT_SIGNATURE", false, "error"],
    ["TOO_MANY_TOOL_CALLS", false, "error"],
    ["SOMETHING_NEW", false, "error"],
    [undefined, false, "stop"],
  ])("%s with a call: %s is %s", (reason, withCall, finish) => {
    expect(finishOf(reason, withCall)).toBe(finish);
  });

  test("the table lists the content filters once", () => {
    expect(Object.entries(GEMINI_FINISH).filter(([, finish]) => finish === "content_filter").length).toBe(9);
  });
});

describe("a provider failure becomes the OpenRouter error (fixtures)", () => {
  const files = [1, 2, 3, 4].map((n) => `error.${n}.provider.json`);

  test.each(files)("%s", (file) => {
    const failure = readFixture<{ status?: number; body?: unknown }>("gemini", "errors", file);
    const mapped = geminiConverter.errorMap(failure);
    golden(fixturePath(DIR, "errors", file.replace(".provider.", ".openrouter.")), mapped);
    expectValidError(mapped.body);
  });
});
