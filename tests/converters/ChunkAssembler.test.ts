import { describe, expect, test } from "bun:test";

import { ChunkAssembler, assembleChunks } from "@agent-harness/core/converters/ChunkAssembler";
import type { ChatStreamChunk } from "@agent-harness/core/converters/Converter";

import { expectStreamEqualsResult, expectValidChunk, expectValidResult } from "./Support";

const chunk = (choice: Record<string, unknown> | null, extra: Record<string, unknown> = {}): ChatStreamChunk =>
  ({
    id: "c1",
    object: "chat.completion.chunk",
    created: 1,
    model: "m",
    choices: choice === null ? [] : [{ index: 0, finish_reason: null, delta: {}, ...choice }],
    ...extra,
  }) as ChatStreamChunk;

const CHUNKS: ChatStreamChunk[] = [
  chunk({ delta: { role: "assistant", reasoning_details: [{ type: "reasoning.text", index: 0, text: "th", format: "anthropic-claude-v1" }] } }),
  chunk({ delta: { reasoning_details: [{ type: "reasoning.text", index: 0, text: "ink" }] } }),
  chunk({ delta: { reasoning_details: [{ type: "reasoning.text", index: 0, signature: "sig" }] } }),
  chunk({ delta: { content: "Hel" } }),
  chunk({ delta: { content: "lo" } }),
  chunk({ delta: { tool_calls: [{ index: 0, id: "t1", type: "function", function: { name: "f", arguments: '{"a"' } }] } }),
  chunk({ delta: { tool_calls: [{ index: 0, function: { arguments: ":1}" } }] } }),
  chunk({ finish_reason: "tool_calls" }),
  chunk(null, { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }),
];

describe("ChunkAssembler", () => {
  test("deltas add up to the one result: text, reasoning by index, tool arguments, finish and usage", () => {
    CHUNKS.forEach(expectValidChunk);
    const result = assembleChunks(CHUNKS);
    expectValidResult(result);
    expect(result.choices[0]).toEqual({
      index: 0,
      finish_reason: "tool_calls",
      message: {
        role: "assistant",
        content: "Hello",
        reasoning_details: [{ type: "reasoning.text", index: 0, text: "think", signature: "sig", format: "anthropic-claude-v1" }],
        tool_calls: [{ id: "t1", type: "function", function: { name: "f", arguments: '{"a":1}' } }],
      },
    });
    expect(result.usage).toEqual({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 });
  });

  test("the same pieces cut elsewhere give the same result", () => {
    const whole = assembleChunks(CHUNKS);
    const merged = [chunk({ delta: { content: "Hello" } }), ...CHUNKS.filter((_, i) => i !== 3 && i !== 4)];
    expectStreamEqualsResult(merged, whole);
  });

  test("an in-band error is kept apart and what came before it is still returned", () => {
    const assembler = new ChunkAssembler();
    assembler.push(chunk({ delta: { content: "par" } }));
    assembler.push(chunk(null, { error: { code: 500, message: "boom", metadata: { error_type: "server" } } }));
    expect(assembler.error?.message).toBe("boom");
    expect(assembler.end().choices[0]?.message.content).toBe("par");
  });
});
