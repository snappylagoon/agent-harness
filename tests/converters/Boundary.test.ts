import { describe, expect, test } from "bun:test";

import { callErrorOfChat, callErrorOfChunk, chatPieces } from "@agent-harness/core/converters/Boundary";
import { ChatErrorType, chatError } from "@agent-harness/core/converters/Converter";
import type { ChatStreamChunk } from "@agent-harness/core/converters/Converter";
import { AiCallErrorKind } from "@agent-harness/core/Errors";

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
