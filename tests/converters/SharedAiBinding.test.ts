import { expect, test } from "bun:test";
import type { AiProvider, GenerationEvent } from "@snappylagoon/ai/contracts";
import { createReplayProvider } from "@snappylagoon/ai/testing";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { SharedAiBinding, createSharedOpenAiBinding, sharedAiError } from "@agent-harness/core/SharedAi";
import { toSharedAiRequest } from "@agent-harness/core/bindings/shared-ai/Request";
import type { ChatRequest } from "@agent-harness/core/converters/Converter";
import { ConverterProtocol } from "@agent-harness/core/converters/Registry";
import { collect, providerOf, routeOf, sse } from "../bindings/Support";

const protocol = ConverterProtocol.OpenAi;
const route = routeOf(providerOf(protocol), "m");
const request: ChatRequest = { model: "m", messages: [{ role: "user", content: "hello" }] };
const identity = { nextId: () => "shared-fixture", nowSeconds: () => 0 };
const binding = (events: readonly GenerationEvent[]) => new SharedAiBinding({ ...identity, provider: createReplayProvider(protocol, events) });

test("maps supported messages, tools, stops and strict JSON output", () => {
  const converted = toSharedAiRequest({ ...request, temperature: 0, max_completion_tokens: 8, stop: "end",
    messages: [{ role: "assistant", content: null, tool_calls: [{ type: "function", id: "c", function: { name: "lookup", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "c", content: "answer" }],
    tools: [{ type: "function", function: { name: "lookup", parameters: { type: "object" } } }],
    tool_choice: { type: "function", function: { name: "lookup" } },
    response_format: { type: "json_schema", json_schema: { name: "answer", strict: true, schema: { type: "object" } } },
  }, route.model);
  expect(converted).toStrictEqual({ ok: true, value: { model: route.model,
    messages: [{ role: "assistant", content: [{ type: "tool_call", id: "c", name: "lookup", arguments: "{}" }] },
      { role: "tool", content: [{ type: "tool_result", id: "c", content: "answer" }] }],
    temperature: 0, maxOutputTokens: 8, stop: ["end"], toolChoice: { name: "lookup" },
    tools: [{ name: "lookup", parameters: { type: "object" } }], output: { type: "json", name: "answer", schema: { type: "object" } },
  } });
});

test.each([
  { ...request, reasoning: { effort: "high" } },
  { ...request, provider: { only: ["specific"] } },
  { ...request, messages: [{ role: "user", content: [{ type: "text", text: "cached", cache_control: { type: "ephemeral" } }] }] },
  { ...request, messages: [{ role: "assistant", content: "", reasoning_details: [{ type: "reasoning.text", text: "signed", signature: "signature" }] }] },
  { ...request, max_tokens: 8 },
] satisfies ChatRequest[])("refuses unsupported input before provider invocation %#", async candidate => {
  let calls = 0;
  const provider: AiProvider = { id: protocol, async *stream() { calls++; yield { type: "finish", reason: "stop" }; } };
  const adapter = new SharedAiBinding({ ...identity, provider });
  expect(await collect(adapter.stream(candidate, route))).toMatchObject([{ code: AiErrorCode.UnsupportedSetting }]);
  expect(calls).toBe(0);
});

const events: GenerationEvent[] = [
  { type: "reasoning_delta", index: 1, text: "thought" },
  { type: "text_delta", index: 0, text: "answer" },
  { type: "tool_call_start", index: 2, id: "call", name: "lookup" },
  { type: "tool_arguments_delta", index: 2, text: "{}" },
  { type: "usage", usage: { inputTokens: 7, outputTokens: 5, cacheReadTokens: 3, reasoningTokens: 2 } },
  { type: "finish", reason: "tool_calls" },
];
test("deterministic provider reaches Harness result with reasoning, tools and usage", async () => {
  expect(await binding(events).generate(request, route)).toMatchObject({ choices: [{ finish_reason: "tool_calls", message: {
    content: "answer", reasoning: "thought", tool_calls: [{ id: "call", function: { name: "lookup", arguments: "{}" } }],
  } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, completion_tokens_details: { reasoning_tokens: 2 } } });
});

test("missing terminal event becomes a Harness stream error", async () => {
  expect((await collect(binding(events.slice(0, 1)).stream(request, route))).at(-1)).toMatchObject({ code: AiErrorCode.StreamError, retryable: false });
});

test.each([401, 429, 503])("maps HTTP %i with status and retryability", status => {
  const code = status === 401 ? "authentication" : status === 429 ? "rate_limit" : "unavailable";
  expect(sharedAiError({ code, message: "fixture", status, retryable: status !== 401 }))
    .toMatchObject({ status, kind: status === 429 ? "throttle" : status === 503 ? "transport" : "request", retryable: status !== 401 });
});

test("pre-abort never invokes the provider", async () => {
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  const provider: AiProvider = { id: protocol, async *stream() { calls++; yield { type: "finish", reason: "stop" }; } };
  const adapter = new SharedAiBinding({ ...identity, provider });
  expect(await collect(adapter.stream(request, route, controller.signal))).toMatchObject([{ code: AiErrorCode.Canceled, retryable: false }]);
  expect(calls).toBe(0);
});

test("abort releases a blocked provider and requests iterator cleanup", async () => {
  const controller = new AbortController();
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  let returned = 0;
  const provider: AiProvider = { id: protocol, stream: () => ({ [Symbol.asyncIterator]: () => ({
    next() { entered(); return new Promise<IteratorResult<GenerationEvent>>(() => {}); },
    async return() { returned++; return { done: true, value: undefined }; },
  }) }) };
  const pending = collect(new SharedAiBinding({ ...identity, provider }).stream(request, route, controller.signal));
  await started;
  controller.abort();
  expect((await pending).at(-1)).toMatchObject({ code: AiErrorCode.Canceled, retryable: false });
  expect(returned).toBe(1);
}, 1000);

test("consumer break closes its owned provider iterator", async () => {
  let disposed = false;
  const provider: AiProvider = { id: protocol, async *stream() {
    try { yield { type: "text_delta", index: 0, text: "first" }; yield { type: "finish", reason: "stop" }; }
    finally { disposed = true; }
  } };
  for await (const _item of new SharedAiBinding({ ...identity, provider }).stream(request, route)) break;
  expect(disposed).toBe(true);
});

test("provider stream error remains terminal without an adapter retry", async () => {
  let calls = 0;
  const provider: AiProvider = { id: protocol, async *stream() {
    calls++;
    yield { type: "text_delta", index: 0, text: "partial" };
    yield { type: "error", error: { code: "unavailable", message: "fixture", retryable: true, status: 503 } };
  } };
  const items = await collect(new SharedAiBinding({ ...identity, provider }).stream(request, route));
  expect(items).toHaveLength(2);
  expect(items.at(-1)).toMatchObject({ status: 503, retryable: true });
  expect(calls).toBe(1);
});

test("injected OpenAI-compatible provider and runtime produce the Harness result", async () => {
  const sent: { url: string; body: unknown }[] = [];
  const adapter = createSharedOpenAiBinding({ ...identity, id: protocol, baseUrl: "https://fixture.invalid/v1",
    fetch: async (url, init) => {
      sent.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(sse(
        { choices: [{ index: 0, delta: { content: "answer" }, finish_reason: null }] },
        { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
        { choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 3 } } },
        "[DONE]",
      ), { headers: { "content-type": "text/event-stream" } });
    },
  });
  expect(await adapter.generate({ ...request, max_completion_tokens: 8 }, route)).toMatchObject({
    choices: [{ message: { content: "answer" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  });
  expect(sent).toStrictEqual([{ url: "https://fixture.invalid/v1/chat/completions", body: {
    model: "m", messages: [{ role: "user", content: "hello" }], stream: true,
    stream_options: { include_usage: true }, max_completion_tokens: 8,
  } }]);
});

test("partial usage stays unknown and explicit zero survives a later snapshot", async () => {
  const partial = binding([{ type: "usage", usage: { outputTokens: 0 } }, { type: "finish", reason: "stop" }]);
  expect(await partial.generate(request, route)).not.toHaveProperty("usage");
  const merged = binding([
    { type: "usage", usage: { outputTokens: 0, reasoningTokens: 0 } },
    { type: "usage", usage: { inputTokens: 0 } },
    { type: "finish", reason: "stop" },
  ]);
  expect(await merged.generate(request, route)).toMatchObject({ usage: {
    prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, completion_tokens_details: { reasoning_tokens: 0 },
  } });
});
