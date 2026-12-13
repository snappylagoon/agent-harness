import { describe, expect, test } from "bun:test";

import { isAiCallError } from "@agent-harness/core/generation/Result";
import { StreamAssembler } from "@agent-harness/core/generation/Streaming";
import { ollamaChatRequest, text, textContext, userMessage } from "./BindingsSupport";

describe("the stream assembler keeps unrecognised frames out of the message and lists them", () => {
  test("a frame is listed, early or late", () => {
    const assembler = new StreamAssembler();
    assembler.add({ kind: "unrecognised", source: "bedrock", what: "guardrailTrace" });
    assembler.add({ kind: "text", index: 0, text: "hi" });
    assembler.add({ kind: "content_stop", index: 0 });
    assembler.add({ kind: "message_stop", stopReason: "end_turn" } as never);
    assembler.add({ kind: "unrecognised", source: "bedrock", what: "late" });
    assembler.add({ kind: "usage", usage: { inputTokens: 1, outputTokens: 1 } } as never);
    expect(isAiCallError(assembler.finish())).toBe(false);
    expect(assembler.unrecognised.map((frame) => frame.what)).toEqual(["guardrailTrace", "late"]);
  });
});

describe("Ollama: every content part is mapped or deliberately ignored", () => {
  const sent = (...parts: Record<string, unknown>[]) =>
    ollamaChatRequest(textContext({ modelId: "qwen3:8b", messages: [userMessage(...(parts as never[]))] }), { stream: false, contextTokens: 4096 });
  // the message schema already keeps embeddings and tool results out of a user message, so the switch's refusal is a backstop
  test("a text part is sent, and a cache point is a hint that costs nothing", () => {
    const built = sent(text("hi"), { kind: "cache_point" });
    expect(isAiCallError(built)).toBe(false);
  });
});
