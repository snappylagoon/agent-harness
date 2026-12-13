import { expect, test } from "bun:test";
import { createOpenAiConverter, OpenAiDialect } from "@agent-harness/core/converters/openai";
import type { ChatRequest, RequestContext } from "@agent-harness/core/converters/Converter";

const converter = createOpenAiConverter({ dialect: OpenAiDialect.DeepSeek, maxTokensField: "max_tokens" });
const context: RequestContext = { model: { provider: "openai", id: "deepseek-flash" }, policy: { requireParameters: true }, media: new Map(), ids: { next: (prefix) => prefix } };

test.each([
  ["none", { type: "disabled" }, undefined],
  ["low", { type: "enabled" }, "low"],
  ["high", { type: "enabled" }, "high"],
  ["max", { type: "enabled" }, "max"],
] as const)("DeepSeek maps effort %s to its thinking toggle", (effort, thinking, wireEffort) => {
  const result = converter.toProviderRequest({ messages: [{ role: "user", content: "Hi" }], max_completion_tokens: 32, reasoning: { effort } } as ChatRequest, context);
  expect(result.ok).toBe(true);
  if (result.ok) {
    expect(result.value.body).toMatchObject({ thinking, max_tokens: 32 });
    expect(result.value.body["reasoning_effort"]).toBe(wireEffort);
    expect(result.value.body["max_completion_tokens"]).toBeUndefined();
  }
});

test.each([
  { reasoning: "Use the tool." },
  { reasoning_details: [{ type: "reasoning.text", text: "Use the tool.", index: 0 }] },
])("DeepSeek replays assistant reasoning %p under reasoning_content", (reasoning) => {
  const toolCalls = [{ id: "call_1", type: "function", function: { name: "echo", arguments: "{}" } }];
  const request = { messages: [{ role: "assistant", content: null, ...reasoning, tool_calls: toolCalls }, { role: "tool", tool_call_id: "call_1", content: "ok" }] } as ChatRequest;
  const converted = converter.toProviderRequest(request, context);
  expect(converted.ok && converted.value.body["messages"]).toEqual([
    { role: "assistant", content: null, reasoning_content: "Use the tool.", tool_calls: toolCalls },
    request.messages[1],
  ]);
});

test("DeepSeek supplies an empty reasoning field when a previous assistant did not think", () => {
  const result = converter.toProviderRequest({ messages: [{ role: "assistant", content: "OK" }] } as ChatRequest, context);
  expect(result.ok && result.value.body["messages"]).toEqual([{ role: "assistant", content: "OK", reasoning_content: "" }]);
});
