import { expect, test } from "bun:test";
import { SharedAiBinding, createSharedOpenAiBinding } from "@agent-harness/core/BindingComposition";
import type { SharedAiBindingOptions } from "@agent-harness/core/BindingComposition";
import { ManualClock, SystemClock } from "@agent-harness/core/Clock";
import type { Clock } from "@agent-harness/core/Clock";
import { AiCallErrorKind } from "@agent-harness/core/Errors";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { AiContentKind } from "@agent-harness/core/Messages";
import { isAiCallError } from "@agent-harness/core/generation/Result";
import { ConverterProtocol } from "@agent-harness/core/converters/Registry";
import type { ChatRequest } from "@agent-harness/core/converters/Converter";
import type { OpenAiCompatibleOptions } from "@snappylagoon/ai/providers/openai-compatible";
import { createReplayProvider } from "@snappylagoon/ai/testing";
import { providerOf, routeOf, sse } from "../bindings/Support";

const protocol = ConverterProtocol.OpenAi;
const route = routeOf(providerOf(protocol), "m");
const request: ChatRequest = { model: "m", messages: [{ role: "user", content: "hello" }] };
const identity = { nextId: () => "retry-fixture", nowSeconds: () => 0 };
const success = () => new Response(sse({ choices: [{ index: 0, delta: { content: "answer" }, finish_reason: "stop" }] }, "[DONE]"), { headers: { "content-type": "text/event-stream" } });
const failed = (header?: string) => new Response(JSON.stringify({ error: { code: "fixture_limit", message: "retry" } }), {
  status: 429, headers: header === undefined ? {} : { "retry-after": header },
});
const create = (fetch: OpenAiCompatibleOptions["fetch"], options: Partial<Pick<SharedAiBindingOptions, "attempts" | "clock" | "onUsage">> = {}) =>
  createSharedOpenAiBinding({ ...identity, id: protocol, baseUrl: "https://fixture.invalid/v1", clock: new ManualClock(), ...options, fetch });

test("composition uses the existing three-attempt default and exponential clock", async () => {
  const clock = new ManualClock();
  let calls = 0;
  const adapter = create(async () => ++calls < 3 ? failed() : success(), { clock });
  expect(await adapter.generate(request, route)).toMatchObject({ choices: [{ message: { content: "answer" } }] });
  expect(calls).toBe(3);
  expect(clock.sleeps).toEqual([0.5, 1]);
});

test("configured attempts bound repeated failures", async () => {
  const clock = new ManualClock();
  let calls = 0;
  const adapter = create(async () => { calls++; return failed(); }, { attempts: 2, clock });
  expect(await adapter.generate(request, route)).toMatchObject({ code: "fixture_limit", partial: null });
  expect(calls).toBe(2);
  expect(clock.sleeps).toEqual([0.5]);
});

test.each([
  ["2", 2],
  ["Sat, 01 Jan 2000 00:00:12 GMT", 12],
  ["0", 0.5],
  ["-1", 0.5],
  ["invalid", 0.5],
] as const)("Retry-After %s is a minimum delay without shortening backoff", async (header, expected) => {
  const clock = new ManualClock();
  let calls = 0;
  const adapter = create(async () => ++calls === 1 ? failed(header) : success(), { clock });
  expect(await adapter.generate(request, route)).toMatchObject({ choices: [{ message: { content: "answer" } }] });
  expect(calls).toBe(2);
  expect(clock.sleeps).toEqual([expected]);
});

test("exhausted error retains Retry-After metadata", async () => {
  const clock = new ManualClock();
  const adapter = create(async () => failed("2"), { attempts: 1, clock });
  expect(await adapter.generate(request, route)).toMatchObject({ retryAfterMs: 2000, status: 429, retryable: true });
  expect(clock.sleeps).toEqual([]);
});

test("caller cancellation releases a legacy clock wait and cannot open a later attempt", async () => {
  const controller = new AbortController();
  let entered!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  let release!: () => void;
  const sleeping = new Promise<void>(resolve => { release = resolve; });
  const delays: number[] = [];
  const clock: Clock = { now: () => new Date(0), sleep(seconds) { delays.push(seconds); entered(); return sleeping; } };
  let calls = 0;
  const adapter = create(async () => { calls++; return failed("10"); }, { clock });
  const pending = adapter.generate(request, route, controller.signal);
  await waiting;
  controller.abort();
  expect(await pending).toMatchObject({ kind: AiCallErrorKind.Canceled, code: AiErrorCode.Canceled, retryable: false });
  release();
  await Promise.resolve();
  expect(delays).toEqual([10]);
  expect(calls).toBe(1);
}, 1000);

test("system clock sleep is cancellable without waiting for its timer", async () => {
  const clock = new SystemClock();
  const controller = new AbortController();
  const pending = clock.sleep(60, controller.signal);
  controller.abort();
  await expect(pending).rejects.toBe(controller.signal.reason);
}, 1000);

test("observed usage prevents a duplicate provider attempt", async () => {
  const replay = createReplayProvider(protocol, [
    { type: "usage", usage: { inputTokens: 2, outputTokens: 1 } },
    { type: "error", error: { code: "unavailable", message: "fixture", retryable: true } },
  ]);
  let calls = 0;
  const observed: unknown[] = [];
  const clock = new ManualClock();
  const adapter = new SharedAiBinding({ ...identity, clock, attempts: 3,
    provider: { ...replay, stream(request, options) { calls++; return replay.stream(request, options); } },
    onUsage: value => observed.push(value),
  });
  expect(await adapter.generate(request, route)).toMatchObject({ retryable: true });
  expect(calls).toBe(1);
  expect(observed).toHaveLength(1);
  expect(clock.sleeps).toEqual([]);
});

test("terminal provider error preserves text, reasoning, complete tools and raw stop details", async () => {
  const clock = new ManualClock();
  let calls = 0;
  const adapter = create(async () => {
    calls++;
    return new Response(sse(
      { choices: [{ index: 0, delta: { reasoning_content: "thought" }, finish_reason: null }] },
      { choices: [{ index: 0, delta: { content: "partial" }, finish_reason: null }] },
      { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call", type: "function", function: { name: "lookup", arguments: '{"x":1}' } }] }, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: "length", native_finish_reason: "fixture_native_limit" }] },
      { error: { code: 503, message: "fixture down" } },
    ), { headers: { "content-type": "text/event-stream" } });
  }, { clock });
  const result = await adapter.generate(request, route);
  expect(result).toMatchObject({ providerStopReason: "fixture_native_limit", retryable: true, partial: { content: [
    { kind: AiContentKind.Reasoning, text: "thought" },
    { kind: AiContentKind.Text, text: "partial" },
    { kind: AiContentKind.ToolUse, toolUseId: "call", name: "lookup", input: { x: 1 } },
  ] } });
  expect(calls).toBe(1);
  expect(clock.sleeps).toEqual([]);
});

test("incomplete tool JSON preserves text and complete tools without inventing input", async () => {
  let calls = 0;
  const adapter = create(async () => {
    calls++;
    return new Response(sse(
      { choices: [{ index: 0, delta: { content: "partial" }, finish_reason: null }] },
      { choices: [{ index: 0, delta: { tool_calls: [
        { index: 0, id: "complete", type: "function", function: { name: "lookup", arguments: '{"x":1}' } },
        { index: 1, id: "incomplete", type: "function", function: { name: "lookup", arguments: '{"x":' } },
        { index: 2, id: "empty", type: "function", function: { name: "lookup", arguments: "" } },
      ] }, finish_reason: null }] },
      { error: { code: 503, message: "fixture down" } },
    ), { headers: { "content-type": "text/event-stream" } });
  });
  const result = await adapter.generate(request, route);
  if (!isAiCallError(result)) throw new Error("Expected a terminal error");
  expect(result.partial?.content).toMatchObject([{ kind: AiContentKind.Text, text: "partial" },
    { kind: AiContentKind.ToolUse, toolUseId: "complete", input: { x: 1 } },
  ]);
  expect(result.partial?.content).toHaveLength(2);
  expect(calls).toBe(1);
});

test("unknown raw finish remains on its terminal error without replay", async () => {
  let calls = 0;
  const adapter = create(async () => {
    calls++;
    return new Response(sse({ choices: [{ index: 0, delta: { content: "partial" }, finish_reason: "fixture_unknown_stop" }] }, "[DONE]"), { headers: { "content-type": "text/event-stream" } });
  });
  expect(await adapter.generate(request, route)).toMatchObject({ code: AiErrorCode.StreamError, providerStopReason: "fixture_unknown_stop", partial: { content: [{ kind: AiContentKind.Text, text: "partial" }] } });
  expect(calls).toBe(1);
});

test("caller cancellation after text retains partial output and never retries", async () => {
  const controller = new AbortController();
  let body!: ReadableStreamDefaultController<Uint8Array>;
  let calls = 0;
  const adapter = create(async () => {
    calls++;
    return new Response(new ReadableStream<Uint8Array>({ start(stream) {
      body = stream;
      body.enqueue(new TextEncoder().encode(sse({ choices: [{ index: 0, delta: { content: "partial" }, finish_reason: null }] })));
    } }), { headers: { "content-type": "text/event-stream" } });
  });
  const items = [];
  for await (const item of adapter.stream(request, route, controller.signal)) {
    items.push(item);
    if ("chunk" in item) controller.abort();
  }
  expect(items.at(-1)).toMatchObject({ kind: AiCallErrorKind.Canceled, code: AiErrorCode.Canceled, partial: { content: [{ kind: AiContentKind.Text, text: "partial" }] } });
  expect(calls).toBe(1);
});

test("reasoning-only partial has no fabricated empty text block", async () => {
  const adapter = new SharedAiBinding({ ...identity, provider: createReplayProvider(protocol, [
    { type: "reasoning_delta", index: 0, text: "thought" },
    { type: "error", error: { code: "provider", message: "fixture", retryable: false } },
  ]) });
  const result = await adapter.generate(request, route);
  if (!isAiCallError(result)) throw new Error("Expected a terminal error");
  expect(result.partial?.content).toMatchObject([{ kind: AiContentKind.Reasoning, text: "thought" }]);
  expect(result.partial?.content).toHaveLength(1);
});
