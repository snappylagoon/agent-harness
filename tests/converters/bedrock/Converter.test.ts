import { describe, expect, test } from "bun:test";

import { toChatRequest } from "@agent-harness/core/converters/Chat";
import { BEDROCK_CONVERTER_ID, bedrockCapabilities, createBedrockConverter } from "@agent-harness/core/converters/bedrock/index";
import type { ChatRequest, ChatStreamChunk } from "@agent-harness/core/converters/Converter";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";

import { WEATHER_TOOL, textContext } from "../../core/BindingsSupport";
import { expectStreamEqualsResult, expectUsageArithmetic, expectValidChunk, expectValidError, expectValidResult } from "../Support";
import { sequentialIds } from "../WireSupport";
import { CASES } from "./Cases";

const converter = createBedrockConverter();
const SONNET = "eu.anthropic.claude-sonnet-4-6";
const rctx = (modelId = SONNET) => ({ model: { provider: BEDROCK_CONVERTER_ID, id: modelId }, id: "gen-1", created: 1_700_000_000, ids: sequentialIds() });
const qctx = (modelId = SONNET, requireParameters = false) => ({ model: { provider: BEDROCK_CONVERTER_ID, id: modelId }, policy: { requireParameters }, media: new Map(), ids: sequentialIds() });

function chat(overrides: Partial<ChatRequest> = {}): ChatRequest {
  const built = toChatRequest(CASES["plain-text"]!);
  if (!built.ok) {
    throw new Error("the case does not convert");
  }
  return { ...built.value, ...overrides } as ChatRequest;
}

describe("a refusal is a value, named by its field and its harness code", () => {
  const rows: [string, Partial<ChatRequest>, string, string][] = [
    ["temperature 0", { temperature: 0 }, "temperature", AiErrorCode.UnsupportedValue],
    ["a seed", { seed: 7 }, "seed", AiErrorCode.UnsupportedSetting],
    ["a response format", { response_format: { type: "json_object" } }, "response_format", AiErrorCode.UnsupportedSetting],
    ["a forced tool with no tools", { tool_choice: "required" }, "tool_choice", AiErrorCode.UnsupportedSetting],
    ["a server tool", { tools: [{ type: "openrouter:web_search" } as never] }, "tools", AiErrorCode.UnsupportedSetting],
    ["an http image", { messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "https://x.test/a.png" } }] }] }, "messages[0].content[0]", AiErrorCode.UnsupportedSource],
    ["an audio part", { messages: [{ role: "user", content: [{ type: "input_audio", input_audio: { data: "AA", format: "wav" } }] }] }, "messages[0].content[0]", AiErrorCode.UnsupportedContent],
  ];
  test.each(rows)("%s", (_name, overrides, field, code) => {
    const converted = converter.toProviderRequest(chat(overrides), qctx());
    expect(converted.ok).toBe(false);
    expect(converted.ok ? undefined : converted.error).toMatchObject({ field, code });
  });

  test("a hint with no Converse field is dropped and reported, or refused under require_parameters", () => {
    const loose = converter.toProviderRequest(chat({ top_k: 5 }), qctx());
    expect(loose.ok && loose.value.report.dropped.map((entry) => entry.field)).toEqual(["top_k"]);
    expect(converter.toProviderRequest(chat({ top_k: 5 }), qctx(SONNET, true)).ok).toBe(false);
  });

  test("a forced tool is refused while the model thinks", () => {
    const thinking = toChatRequest(textContext({ modelId: SONNET, tools: [WEATHER_TOOL], settings: { reasoning: "high", toolChoice: { any: true, name: null } } }));
    expect(thinking.ok && converter.toProviderRequest(thinking.value, qctx()).ok).toBe(false);
  });
});

const answer = {
  output: { message: { role: "assistant", content: [
    { reasoningContent: { reasoningText: { text: "hm", signature: "sig" } } },
    { text: "Hi " },
    { text: "there" },
    { toolUse: { toolUseId: "t1", name: "weather", input: { city: "Porto" } } },
  ] } },
  stopReason: "tool_use",
  usage: { inputTokens: 10, outputTokens: 5, cacheReadInputTokens: 100, cacheWriteInputTokens: 20 },
};

describe("a Converse answer becomes a chat result", () => {
  test("content, reasoning with its origin, a tool call and usage that adds the cache back", () => {
    const converted = converter.fromProviderResponse(answer, rctx());
    expect(converted.ok).toBe(true);
    if (!converted.ok) {
      return;
    }
    expectValidResult(converted.value);
    const choice = converted.value.choices[0]!;
    expect(choice.finish_reason).toBe("tool_calls");
    expect(choice.message).toMatchObject({
      content: "Hi there",
      reasoning: "hm",
      reasoning_details: [{ type: "reasoning.text", text: "hm", signature: "sig", format: "anthropic-claude-v1" }],
      tool_calls: [{ id: "t1", function: { name: "weather", arguments: JSON.stringify({ city: "Porto" }) } }],
    });
    expect(converted.value.usage).toMatchObject({ prompt_tokens: 130, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 100, cache_write_tokens: 20 } });
    expectUsageArithmetic(converted.value.usage!);
  });

  test("another family's reasoning carries no origin", () => {
    const converted = converter.fromProviderResponse({ ...answer, stopReason: "end_turn" }, rctx("eu.amazon.nova-pro-v1:0"));
    expect(converted.ok && converted.value.choices[0]!.message.reasoning_details?.[0]).not.toHaveProperty("format");
  });

  const finishes: [string, string][] = [["end_turn", "stop"], ["stop_sequence", "stop"], ["tool_use", "tool_calls"], ["max_tokens", "length"], ["model_context_window_exceeded", "length"], ["guardrail_intervened", "content_filter"], ["content_filtered", "content_filter"], ["something_new", "stop"]];
  test.each(finishes)("stop reason %s is finish reason %s", (stop, finish) => {
    const converted = converter.fromProviderResponse({ ...answer, stopReason: stop }, rctx());
    expect(converted.ok && converted.value.choices[0]!.finish_reason).toBe(finish);
  });

  test.each(["malformed_tool_use", "malformed_model_output"])("%s is a retryable error, not a finish", (stop) => {
    const converted = converter.fromProviderResponse({ ...answer, stopReason: stop }, rctx());
    expect(converted.ok ? undefined : converted.error).toMatchObject({ retryable: true, body: { error: { metadata: { provider_code: stop } } } });
  });

  test("no token counts is an error: usage is never guessed", () => {
    expect(converter.fromProviderResponse({ ...answer, usage: undefined }, rctx()).ok).toBe(false);
  });
});

const events = [
  { messageStart: { role: "assistant" } },
  { contentBlockDelta: { contentBlockIndex: 0, delta: { reasoningContent: { text: "hm" } } } },
  { contentBlockDelta: { contentBlockIndex: 0, delta: { reasoningContent: { signature: "sig" } } } },
  { contentBlockStop: { contentBlockIndex: 0 } },
  { contentBlockDelta: { contentBlockIndex: 1, delta: { text: "Hi " } } },
  { contentBlockDelta: { contentBlockIndex: 1, delta: { text: "there" } } },
  { contentBlockStop: { contentBlockIndex: 1 } },
  { contentBlockStart: { contentBlockIndex: 2, start: { toolUse: { toolUseId: "t1", name: "weather" } } } },
  { contentBlockDelta: { contentBlockIndex: 2, delta: { toolUse: { input: '{"city":' } } } },
  { contentBlockDelta: { contentBlockIndex: 2, delta: { toolUse: { input: '"Porto"}' } } } },
  { contentBlockStop: { contentBlockIndex: 2 } },
  { messageStop: { stopReason: "tool_use" } },
  { metadata: { usage: answer.usage } },
];

function run(input: readonly Record<string, unknown>[], close = true): ChatStreamChunk[] {
  const translator = converter.fromProviderStream(rctx());
  const chunks = input.flatMap((event) => translator.push(event));
  return close ? [...chunks, ...translator.end()] : chunks;
}

describe("a Converse stream becomes chat chunks", () => {
  test("the chunks are valid and add up to the whole answer", () => {
    const chunks = run(events);
    chunks.forEach(expectValidChunk);
    const whole = converter.fromProviderResponse(answer, rctx());
    expect(whole.ok).toBe(true);
    if (whole.ok) {
      expectStreamEqualsResult(chunks, whole.value);
    }
  });

  test("an exception event ends the stream with an in-band error", () => {
    const chunks = run([events[0]!, { throttlingException: { message: "slow down" } }, ...events.slice(1)]);
    expect(chunks.find((chunk) => chunk.error !== undefined)?.error).toMatchObject({ code: 429, metadata: { error_type: "rate_limit_exceeded", provider_code: "ThrottlingException" } });
    expect(chunks.filter((chunk) => chunk.error !== undefined)).toHaveLength(1);
  });

  test("a stream that ends before its usage is an error, never a quiet success", () => {
    const chunks = run(events.slice(0, 5));
    expect(chunks.at(-1)?.error).toMatchObject({ code: 500 });
  });
});

describe("a Bedrock failure becomes the OpenRouter error", () => {
  const rows: [string, number, string, boolean][] = [
    ["ThrottlingException", 429, "rate_limit_exceeded", true],
    ["throttlingException", 429, "rate_limit_exceeded", true],
    ["ServiceQuotaExceededException", 429, "rate_limit_exceeded", false],
    ["ValidationException", 400, "invalid_request", false],
    ["AccessDeniedException", 403, "permission_denied", false],
    ["ResourceNotFoundException", 404, "not_found", false],
    ["ModelTimeoutException", 524, "timeout", true],
    ["ServiceUnavailableException", 503, "provider_unavailable", true],
    ["InternalServerException", 500, "server", true],
    ["SomethingNewException", 500, "unmapped", true],
  ];
  test.each(rows)("%s", (name, status, errorType, retryable) => {
    const mapped = converter.errorMap({ name, message: "msg" });
    expect(mapped).toMatchObject({ status, retryable, body: { error: { code: status, metadata: { error_type: errorType } } } });
    expectValidError(mapped.body);
  });

  test("a validation error about the context window is context_length_exceeded", () => {
    expect(converter.errorMap({ name: "ValidationException", message: "Input is too long for the model" }).body.error.metadata.error_type).toBe("context_length_exceeded");
  });
});

describe("what the converter says a model passes", () => {
  test("a Claude model that thinks lists reasoning and the cache; another family does not", () => {
    const claude = bedrockCapabilities({ provider: BEDROCK_CONVERTER_ID, id: SONNET });
    expect(claude.supportedParameters.has("reasoning")).toBe(true);
    expect(claude.detail.cache?.explicitPointsMax).toBe(4);
    const nova = bedrockCapabilities({ provider: BEDROCK_CONVERTER_ID, id: "eu.amazon.nova-pro-v1:0" });
    expect(nova.supportedParameters.has("reasoning")).toBe(false);
    expect(nova.detail.cache).toBeUndefined();
  });

  const probes: [string, Partial<ChatRequest>][] = [
    ["temperature", { temperature: 0.5 }],
    ["top_p", { top_p: 0.9 }],
    ["stop", { stop: ["END"] }],
    ["max_tokens", { max_tokens: 100 }],
    ["top_k", { top_k: 5 }],
    ["frequency_penalty", { frequency_penalty: 0.5 }],
  ];
  test.each(probes)("%s: listed means passed, unlisted means dropped", (param, overrides) => {
    const base = chat({ max_completion_tokens: undefined, temperature: undefined, reasoning: undefined });
    const converted = converter.toProviderRequest({ ...base, ...overrides } as ChatRequest, qctx("eu.amazon.nova-pro-v1:0"));
    const listed = bedrockCapabilities({ provider: BEDROCK_CONVERTER_ID, id: "eu.amazon.nova-pro-v1:0" }).supportedParameters.has(param);
    expect(converted.ok && converted.value.report.dropped.some((entry) => entry.field === param)).toBe(!listed);
  });
});
