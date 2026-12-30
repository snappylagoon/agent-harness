import { describe, expect, test } from "bun:test";

import { fromChatResult, settingsToChat, toChatMessages, toChatRequest } from "@agent-harness/core/converters/Chat";
import type { ChatResult } from "@agent-harness/core/converters/Converter";
import { AiCallErrorKind } from "@agent-harness/core/Errors";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { AiStopReason, isAiCallError } from "@agent-harness/core/generation/Result";
import { AiResolvedTextSettingsSchema } from "@agent-harness/core/generation/Settings";
import { AiCachePointSchema, AiMessageSchema, AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import { AiToolSchema } from "@agent-harness/core/ToolDefinition";
import type { AiMessage } from "@agent-harness/core/Messages";

import { expectToolCallIdsPair, expectValidRequest, expectValidResult } from "./Support";

const message = (role: AiRole, content: unknown[]): AiMessage => AiMessageSchema.parse({ role, content });
const assistant = (content: unknown[]): AiMessage => message(AiRole.ASSISTANT, content);

const result = (choice: Record<string, unknown>, usage?: unknown): ChatResult =>
  ({
    id: "r1",
    object: "chat.completion",
    created: 1,
    model: "m",
    system_fingerprint: null,
    choices: [{ index: 0, finish_reason: "stop", ...choice }],
    usage,
  }) as ChatResult;

const settings = { kind: "text", modelId: "m", maxOutputTokens: 100 };
const resolved = AiResolvedTextSettingsSchema.parse(settings);

describe("toChatRequest", () => {
  test("a conversation with a tool call, its result and cache points is a valid request that pairs its ids", () => {
    const input = {
      system: aiMessageFromText(AiRole.SYSTEM, "be brief"),
      systemCachePoint: AiCachePointSchema.parse({ kind: "cache_point", ttl: "1h" }),
      messages: [
        message(AiRole.USER, [{ kind: "text", text: "hi" }, { kind: "cache_point" }]),
        assistant([
          { kind: "text", text: "calling" },
          { kind: "tool_use", toolUseId: "t1", name: "f", input: { a: 1 } },
        ]),
        message(AiRole.TOOL, [{ kind: "tool_result", toolUseId: "t1", output: "done" }]),
      ],
      tools: [AiToolSchema.parse({ name: "f", description: "d", inputSchema: { type: "object" } })],
      toolsCachePoint: AiCachePointSchema.parse({ kind: "cache_point" }),
      settings: resolved,
    };
    const request = toChatRequest(input, { stream: true });
    if (!request.ok) throw new Error(request.error.message);
    expectValidRequest(request.value);
    expectToolCallIdsPair(request.value);
    expect(request.value.messages[0]).toEqual({ role: "system", content: [{ type: "text", text: "be brief", cache_control: { type: "ephemeral", ttl: "1h" } }] });
    expect(request.value.messages[1]).toEqual({ role: "user", content: [{ type: "text", text: "hi", cache_control: { type: "ephemeral" } }] });
    expect(request.value.messages[3]).toEqual({ role: "tool", tool_call_id: "t1", content: "done" });
    expect((request.value.tools ?? []).at(-1)).toMatchObject({ cache_control: { type: "ephemeral" } });
    expect(request.value).toMatchObject({ model: "m", stream: true, max_completion_tokens: 100 });
  });

  test("an image a tool returned, said after its result, reaches the provider as an image part of its tool message", () => {
    const sent = toChatMessages([
      message(AiRole.USER, [{ kind: "text", text: "look" }]),
      assistant([{ kind: "tool_use", toolUseId: "t1", name: "file_read", input: { op: "image", path: "a.png" } }]),
      message(AiRole.TOOL, [{ kind: "tool_result", toolUseId: "t1", output: "a.png: image/png" }, { kind: "file", mediaType: "image/png", source: { kind: "bytes", data: new Uint8Array([1, 2, 3]) } }]),
    ]);
    if (!sent.ok) throw new Error(sent.error.message);
    expect(sent.value[2]).toEqual({ role: "tool", tool_call_id: "t1", content: [{ type: "text", text: "a.png: image/png" }, { type: "image_url", image_url: { url: "data:image/png;base64,AQID" } }] });
  });

  test("a stored file is refused: a resolver makes it bytes first", () => {
    const stored = message(AiRole.USER, [{ kind: "file", mediaType: "image/png", source: { kind: "stored_file", fileId: "f", sha256: "a".repeat(64) } }]);
    expect(toChatMessages([stored]).ok).toBe(false);
  });
});

describe("settingsToChat", () => {
  const rows: [string, Record<string, unknown>, Record<string, unknown>][] = [
    ["reasoning off is effort none", { reasoning: "off" }, { reasoning: { effort: "none" } }],
    ["an effort is the effort", { reasoning: "high" }, { reasoning: { effort: "high" } }],
    ["a budget is max_tokens", { reasoning: "high", reasoningBudgetTokens: 50 }, { reasoning: { effort: "high", max_tokens: 50 } }],
    ["a forced tool by name", { toolChoice: { name: "f" } }, { tool_choice: { type: "function", function: { name: "f" } } }],
    ["a forced tool, any", { toolChoice: { any: true, name: null } }, { tool_choice: "required" }],
    ["sampling knobs", { temperature: 0.5, topP: 0.9, stopSequences: ["x"], seed: 7 }, { temperature: 0.5, top_p: 0.9, stop: ["x"], seed: 7 }],
  ];
  test.each(rows)("%s", (_name, knobs, expected) => {
    expect(settingsToChat({ ...settings, stopSequences: [], ...knobs } as never)).toMatchObject(expected);
  });
});

describe("fromChatResult", () => {
  test("reasoning signatures, redacted data, text, cache points and tool calls survive the trip out and back", () => {
    const original = assistant([
      { kind: "reasoning", text: "think", signature: "sig", origin: "anthropic" },
      { kind: "reasoning", redactedData: "blob", origin: "anthropic" },
      { kind: "text", text: "answer" },
      { kind: "cache_point", ttl: "5m" },
      { kind: "tool_use", toolUseId: "t1", name: "f", input: { a: 1 } },
    ]);
    const converted = toChatMessages([original]);
    if (!converted.ok) throw new Error(converted.error.message);
    const chat = converted.value[0] as never as ChatResult["choices"][number]["message"];
    const generation = fromChatResult(result({ finish_reason: "tool_calls", message: chat }, { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }));
    if (isAiCallError(generation)) throw new Error(generation.message);
    expect(generation.message.content).toEqual(original.content);
    expect(generation.stopReason).toBe(AiStopReason.ToolUse);
    expect(generation.usage).toMatchObject({ inputTokens: 10, outputTokens: 5 });
  });

  test("usage with cache and reasoning, the raw stop reason and logprobs are carried", () => {
    const chat = result(
      { finish_reason: "length", message: { role: "assistant", content: "cut" }, logprobs: { content: [] } },
      {
        prompt_tokens: 100,
        completion_tokens: 50,
        total_tokens: 150,
        prompt_tokens_details: { cached_tokens: 30, cache_write_tokens: 20 },
        completion_tokens_details: { reasoning_tokens: 9 },
        cost: 0.1,
      },
    );
    expectValidResult(chat);
    const generation = fromChatResult(chat, { providerStopReason: "max_tokens" });
    if (isAiCallError(generation)) throw new Error(generation.message);
    expect(generation).toMatchObject({
      stopReason: AiStopReason.MaxTokens,
      providerStopReason: "max_tokens",
      logprobs: { content: [] },
      usage: { inputTokens: 50, cacheReadTokens: 30, cacheWriteTokens: 20, outputTokens: 50, reasoningTokens: 9, cost: 0.1 },
    });
  });

  const rows: [string, Record<string, unknown>, string | undefined, string][] = [
    ["length with a full window", { finish_reason: "length", message: { role: "assistant", content: "x" } }, "model_context_window_exceeded", AiStopReason.ContextWindow],
    ["content_filter with a refusal", { finish_reason: "content_filter", message: { role: "assistant", content: null, refusal: "no" } }, undefined, AiStopReason.Refusal],
    ["content_filter", { finish_reason: "content_filter", message: { role: "assistant", content: "x" } }, undefined, AiStopReason.ContentFilter],
  ];
  test.each(rows)("%s", (_name, choice, raw, expected) => {
    const generation = fromChatResult(result(choice), raw === undefined ? {} : { providerStopReason: raw });
    if (isAiCallError(generation)) throw new Error(generation.message);
    expect(generation.stopReason as string).toBe(expected);
  });

  const errorRows = [
    { name: "no choices", wire: { ...result({ message: { role: "assistant", content: null } }), choices: [] },
      code: AiErrorCode.InvalidOutput, kind: AiCallErrorKind.Transport, retryable: true },
    { name: "error finish", wire: result({ finish_reason: "error", message: { role: "assistant", content: null } }),
      code: AiErrorCode.InvalidOutput, kind: AiCallErrorKind.Transport, retryable: true },
    { name: "malformed tool input", wire: result({ finish_reason: "tool_calls", message: { role: "assistant", content: null,
      tool_calls: [{ id: "t", type: "function", function: { name: "f", arguments: "[1]" } }],
    } }), code: AiErrorCode.MalformedToolInput, kind: AiCallErrorKind.Request, retryable: false },
  ];
  for (const raw of [undefined, "eos"]) {
    test.each(errorRows)(`nonstream error retains supplied stop metadata (${raw}): $name`, ({ wire, code, kind, retryable }) => {
      const failure = fromChatResult(wire, raw === undefined ? {} : { providerStopReason: raw });
      expect(isAiCallError(failure)).toBe(true);
      expect(failure).toMatchObject({ code, kind, retryable });
      if (raw === undefined) expect(failure).not.toHaveProperty("providerStopReason");
      else expect(failure).toHaveProperty("providerStopReason", raw);
    });
  }

  test("nonstream context-window stop keeps its payload and usage for caller policy", () => {
    const generation = fromChatResult(result(
      { finish_reason: "length", message: { role: "assistant", content: "partial answer" } },
      { prompt_tokens: 3, completion_tokens: 5, total_tokens: 8 },
    ), { providerStopReason: "model_context_window_exceeded" });
    expect(isAiCallError(generation)).toBe(false);
    expect(generation).toMatchObject({ stopReason: AiStopReason.ContextWindow, providerStopReason: "model_context_window_exceeded",
      message: { content: [{ kind: "text", text: "partial answer" }] }, usage: { inputTokens: 3, outputTokens: 5 },
    });
  });

  test("an error finish and tool arguments that are not an object are call errors", () => {
    const failed = fromChatResult(result({ finish_reason: "error", message: { role: "assistant", content: null } }));
    expect(isAiCallError(failed) && failed.retryable).toBe(true);
    const calls = [{ id: "t", type: "function", function: { name: "f", arguments: "[1]" } }];
    const bad = fromChatResult(result({ finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: calls } }));
    expect(isAiCallError(bad) && bad.kind).toBe(AiCallErrorKind.Request);
  });
});

describe("toChatRequest routing", () => {
  test("a settings route is the request's models and provider", () => {
    const routed = AiResolvedTextSettingsSchema.parse({ ...settings, route: { models: ["b/other"], provider: { only: ["x"], require_parameters: true } } });
    const request = toChatRequest({ messages: [aiMessageFromText(AiRole.USER, "hi")], settings: routed });
    if (!request.ok) throw new Error(request.error.message);
    expect(request.value).toMatchObject({ models: ["b/other"], provider: { only: ["x"], require_parameters: true } });
  });
});
