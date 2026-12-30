import { describe, expect, test } from "bun:test";

import { ChunkDeltas, callErrorOfChat, callErrorOfChunk, chatPieces } from "@agent-harness/core/converters/Boundary";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { ChatErrorType, chatError } from "@agent-harness/core/converters/Converter";
import type { ChatStreamChunk } from "@agent-harness/core/converters/Converter";
import { AiCallErrorKind } from "@agent-harness/core/Errors";
import { AiStopReason } from "@agent-harness/core/generation/Result";
import { assemble } from "@agent-harness/core/generation/Streaming";

const chunkOf = (delta: Record<string, unknown>, extra: Record<string, unknown> = {}): ChatStreamChunk =>
  ({ id: "c", object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta, finish_reason: null }], ...extra }) as ChatStreamChunk;

describe("a call error keeps the status and the error_type it came with", () => {
  const rows: [string, number, string, boolean, string][] = [
    ["rate limited", 429, ChatErrorType.RateLimitExceeded, true, AiCallErrorKind.Throttle],
    ["overloaded", 503, ChatErrorType.ProviderUnavailable, true, AiCallErrorKind.Transport],
    ["refused", 400, ChatErrorType.InvalidRequest, false, AiCallErrorKind.Request],
  ];
  test.each(rows)("%s", (_name, status, errorType, retryable, kind) => {
    const error = callErrorOfChat(chatError({ status, message: "m", error_type: errorType as never, retryable }));
    expect(error).toMatchObject({ kind, status, errorType, retryable });
  });

  test("an in-stream error carries its status too", () => {
    const failure = callErrorOfChunk({ code: 529, message: "busy", metadata: { error_type: ChatErrorType.ProviderOverloaded } });
    expect(failure).toMatchObject({ status: 529, errorType: ChatErrorType.ProviderOverloaded, retryable: true });
  });
});

describe("chatPieces", () => {
  test("a chunk that carries nothing is left out, so a failure after it is still a failure before the stream began", () => {
    expect(chatPieces([chunkOf({ role: "assistant" })])).toEqual([]);
    expect(chatPieces([chunkOf({ content: "x" })])).toHaveLength(1);
  });

  test("the first error chunk ends the list, and the raw frame's facts ride with each piece", () => {
    const failing = { ...chunkOf({}), error: { code: 500, message: "boom" } } as ChatStreamChunk;
    const items = chatPieces([chunkOf({ content: "a" }), failing, chunkOf({ content: "b" })], { providerStop: "end_turn", cacheWrite1hTokens: 4 });
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ providerStop: "end_turn", cacheWrite1hTokens: 4 });
    expect(items[1]).toMatchObject({ code: "stream_error", status: 500 });
  });
});

describe("streamed tool-call metadata", () => {
  test("buffers arguments until a later chunk supplies the id and name", () => {
    const stream = new ChunkDeltas();
    expect(stream.chunk(chunkOf({ tool_calls: [{ index: 0, function: { arguments: '{"q":' } }] }))).toEqual([]);
    expect(stream.chunk(chunkOf({ tool_calls: [{ index: 0, id: "call-1", function: { name: "search", arguments: '"term"}' } }] }))).toEqual([
      { kind: "tool_use_start", index: 0, toolUseId: "call-1", name: "search" },
      { kind: "tool_use_input", index: 0, partialJson: '{"q":' },
      { kind: "tool_use_input", index: 0, partialJson: '"term"}' },
    ]);
    expect(stream.chunk(chunkOf({}, { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }))).toMatchObject([
      { kind: "content_stop", index: 0 },
      { kind: "message_stop" },
    ]);
  });

  test("keeps interleaved tool-call arguments on their original blocks", () => {
    const stream = new ChunkDeltas();
    expect(stream.chunk(chunkOf({ tool_calls: [{ index: 0, id: "call-0", function: { name: "first", arguments: "{" } }] }))).toMatchObject([
      { kind: "tool_use_start", index: 0, toolUseId: "call-0", name: "first" },
      { kind: "tool_use_input", index: 0, partialJson: "{" },
    ]);
    expect(stream.chunk(chunkOf({ tool_calls: [{ index: 1, id: "call-1", function: { name: "second", arguments: "{}" } }] }))).toMatchObject([
      { kind: "tool_use_start", index: 1, toolUseId: "call-1", name: "second" },
      { kind: "tool_use_input", index: 1, partialJson: "{}" },
    ]);
    expect(stream.chunk(chunkOf({ tool_calls: [{ index: 0, function: { arguments: "}" } }] }))).toEqual([
      { kind: "tool_use_input", index: 0, partialJson: "}" },
    ]);
    expect(stream.chunk(chunkOf({}, { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }))).toMatchObject([
      { kind: "content_stop", index: 0 },
      { kind: "content_stop", index: 1 },
      { kind: "message_stop" },
    ]);
  });

  test("returns a stream error when tool-call metadata never arrives", () => {
    const stream = new ChunkDeltas();
    expect(stream.chunk(chunkOf({ tool_calls: [{ index: 0, function: { arguments: "{}" } }] }))).toEqual([]);
    expect(stream.chunk(chunkOf({}, { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }))).toMatchObject({
      kind: AiCallErrorKind.Request,
      code: AiErrorCode.StreamError,
      retryable: false,
    });
  });
});

describe("native stop metadata through normalization", () => {
  test.each([
    { finish: "stop", raw: "eos", normalized: AiStopReason.EndTurn },
    { finish: "stop", raw: undefined, normalized: AiStopReason.EndTurn },
    { finish: "length", raw: "max_tokens", normalized: AiStopReason.MaxTokens },
    { finish: "length", raw: "model_context_window_exceeded", normalized: AiStopReason.ContextWindow },
  ])("retains $raw with normalized $normalized", ({ finish, raw, normalized }) => {
    const deltas = new ChunkDeltas().chunk(chunkOf({}, {
      choices: [{ index: 0, delta: { content: "answer" }, finish_reason: finish }],
      usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
    }), raw);
    if (!Array.isArray(deltas)) throw new Error(deltas.message);
    const stop = deltas.filter(delta => delta.kind === "message_stop");
    expect(stop).toHaveLength(1);
    expect(stop[0]).toMatchObject({ stopReason: normalized });
    const result = assemble(deltas);
    if (raw === undefined) {
      expect(stop[0]).not.toHaveProperty("providerStopReason");
      expect(result).not.toHaveProperty("providerStopReason");
    } else {
      expect(stop[0]).toHaveProperty("providerStopReason", raw);
      expect(result).toHaveProperty("providerStopReason", raw);
    }
    if (normalized === AiStopReason.ContextWindow) {
      expect(result).toMatchObject({ code: AiErrorCode.ContextWindowExceeded, retryable: false });
    } else {
      expect(result).toMatchObject({ stopReason: normalized, usage: { inputTokens: 3, outputTokens: 2 } });
    }
  });
});
