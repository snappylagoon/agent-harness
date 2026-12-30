import { expect, test } from "bun:test";
import { createSharedOpenAiBinding } from "@agent-harness/core/BindingComposition";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { chatEvents, chatTurn } from "@agent-harness/core/ChatCall";
import { AiStopReason, isAiCallError } from "@agent-harness/core/generation/Result";
import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import type { ChatRequest } from "@agent-harness/core/converters/Converter";
import { ConverterProtocol } from "@agent-harness/core/converters/Registry";
import { OpenAiCode, openAiErrorMap } from "@agent-harness/core/converters/openai/Errors";
import { callErrorOfChat } from "@agent-harness/core/converters/Boundary";
import type { OpenAiCompatibleOptions } from "@snappylagoon/ai/providers/openai-compatible";
import { collect, providerOf, routeOf, sse } from "../bindings/Support";

const route = routeOf(providerOf(ConverterProtocol.OpenAi), "m");
const request: ChatRequest = { model: "m", messages: [{ role: "user", content: "hello" }] };
const create = (fetch: OpenAiCompatibleOptions["fetch"], readTimeout = 1) => createSharedOpenAiBinding({
  id: ConverterProtocol.OpenAi, baseUrl: "https://fixture.invalid/v1", fetch, readTimeout, attempts: 1,
  nextId: () => "parity", nowSeconds: () => 0,
});
const first = sse({ choices: [{ index: 0, delta: { content: "answer" }, finish_reason: null }] });
const end = sse({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }, "[DONE]");
const response = (text: string) => new Response(text, { headers: { "content-type": "text/event-stream" } });

// A fresh controlled body per call; tests own and close every pending stream.
function controlled() {
  let body!: ReadableStreamDefaultController<Uint8Array>;
  let cancellations = 0;
  const stream = new ReadableStream<Uint8Array>({ start(controller) { body = controller; }, cancel() { cancellations++; } });
  return { response: new Response(stream, { headers: { "content-type": "text/event-stream" } }),
    write(text: string) { body.enqueue(new TextEncoder().encode(text)); },
    finish() { body.close(); }, get cancellations() { return cancellations; } };
}

test("composition preserves mixed user image URLs without detail loss", async () => {
  const sent: unknown[] = [];
  const input: ChatRequest = { ...request, messages: [{ role: "user", content: [
    { type: "text", text: "describe" }, { type: "image_url", image_url: { url: "data:image/png;base64,AA==" } },
  ] }] };
  const adapter = create(async (_url, init) => { sent.push(JSON.parse(String(init.body))); return response(first + end); });
  expect(await adapter.generate(input, route)).toMatchObject({ choices: [{ message: { content: "answer" } }] });
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ messages: input.messages });
});

test.each([
  { ...request, messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "https://fixture.invalid/image", detail: "high" } }] }] },
  { ...request, reasoning: { effort: "high" } },
  { ...request, provider: { only: ["p"] } },
] satisfies ChatRequest[])("composition refuses unrepresentable fields before fetch %#", async input => {
  let calls = 0;
  const adapter = create(async () => { calls++; return response(first + end); });
  expect(await adapter.generate(input, route)).toMatchObject({ code: AiErrorCode.UnsupportedSetting, retryable: false });
  expect(calls).toBe(0);
});

test.each([
  [400, { error: { code: OpenAiCode.ContextLengthExceeded, message: "context limit" } }],
  [429, { error: { code: OpenAiCode.InsufficientQuota, message: "quota" } }],
  [429, { error: { code: "fixture_limit", message: "limited" } }],
  [503, { error: { code: OpenAiCode.ServerIsOverloaded, message: "busy" } }],
  [401, { error: { message: "unauthorized" } }],
] as const)("composition uses the existing HTTP error policy for status %i", async (status, body) => {
  let calls = 0;
  const adapter = create(async () => { calls++; return new Response(JSON.stringify(body), { status }); });
  expect(await adapter.generate(request, route)).toStrictEqual(callErrorOfChat(openAiErrorMap({ status, body })));
  expect(calls).toBe(1);
});

test.each(["ECONNREFUSED", "ENOTFOUND", "ECONNRESET"])("composition retains unreachable %s", async code => {
  const adapter = create(async () => { throw Object.assign(new Error("fixture"), { code }); });
  expect(await adapter.generate(request, route)).toMatchObject({ code: AiErrorCode.Unreachable, retryable: true });
});

test("composition retains native timeout errors", async () => {
  const adapter = create(async () => { throw new DOMException("fixture", "TimeoutError"); });
  expect(await adapter.generate(request, route)).toMatchObject({ code: AiErrorCode.Timeout, retryable: true });
});

test("composition times out uncooperative headers without a second request", async () => {
  let calls = 0;
  let signal: AbortSignal | undefined;
  const adapter = create(async (_url, init) => { calls++; signal = init.signal ?? undefined; return new Promise<Response>(() => {}); }, 0);
  expect(await adapter.generate(request, route)).toMatchObject({ code: AiErrorCode.Timeout, retryable: true });
  expect(calls).toBe(1);
  expect(signal?.aborted).toBe(true);
}, 1000);

test("composition times out an idle body and cancels its reader", async () => {
  const body = controlled();
  let calls = 0;
  const adapter = create(async () => { calls++; return body.response; }, 0);
  expect(await adapter.generate(request, route)).toMatchObject({ code: AiErrorCode.Timeout, retryable: true });
  expect(body.cancellations).toBe(1);
  expect(calls).toBe(1);
}, 1000);

test("raw SSE keepalives reset the idle timeout without inventing chunks", async () => {
  const body = controlled();
  let index = 0;
  const adapter = create(async () => body.response, 0.1);
  const timer = setInterval(() => {
    if (++index < 4) body.write(": heartbeat\n\n");
    else { body.write(first + end); body.finish(); clearInterval(timer); }
  }, 40);
  try {
    expect(await adapter.generate(request, route)).toMatchObject({ choices: [{ message: { content: "answer" } }] });
  } finally { clearInterval(timer); }
}, 2000);

test("composition reports caller cancellation and releases its response body once", async () => {
  const body = controlled();
  const controller = new AbortController();
  let signal: AbortSignal | undefined;
  const adapter = create(async (_url, init) => { signal = init.signal ?? undefined; return body.response; });
  body.write(first);
  const items = [];
  for await (const item of adapter.stream(request, route, controller.signal)) {
    items.push(item);
    if ("chunk" in item) controller.abort("caller reason");
  }
  expect(items.at(-1)).toMatchObject({ code: AiErrorCode.Canceled, retryable: false });
  expect(signal?.aborted).toBe(true);
  expect(body.cancellations).toBe(1);
});

test("composition consumer break aborts its fetch and cancels the reader", async () => {
  const body = controlled();
  let signal: AbortSignal | undefined;
  const adapter = create(async (_url, init) => { signal = init.signal ?? undefined; return body.response; });
  body.write(first);
  for await (const _item of adapter.stream(request, route)) break;
  expect(signal?.aborted).toBe(true);
  expect(body.cancellations).toBe(1);
});

test("composition retains provider details on a terminal in-band error", async () => {
  const body = { error: { code: 429, message: "fixture limited", metadata: { error_type: "rate_limit_exceeded", provider_code: "fixture_limit" } } };
  let calls = 0;
  const adapter = create(async () => { calls++; return response(first + sse(body)); });
  const items = await collect(adapter.stream(request, route));
  expect(items).toHaveLength(2);
  expect(items.at(-1)).toStrictEqual({ ...callErrorOfChat(openAiErrorMap({ status: 429, body })),
    partial: aiMessageFromText(AiRole.ASSISTANT, "answer"),
  });
  expect(calls).toBe(1);
});

test("composition keeps simultaneous failures isolated", async () => {
  const adapter = create(async (_url, init) => {
    const body = JSON.parse(String(init.body)) as { messages: { content: string }[] };
    await Promise.resolve();
    const code = body.messages[0]?.content;
    return new Response(JSON.stringify({ error: { code, message: String(code) } }), { status: 429 });
  });
  const results = await Promise.all(["first_limit", "second_limit"].map(content => adapter.generate({ ...request, messages: [{ role: "user", content }] }, route)));
  expect(results).toMatchObject([{ code: "first_limit", message: "first_limit" }, { code: "second_limit", message: "second_limit" }]);
});

test("composition retains the existing empty-body error", async () => {
  expect(await create(async () => new Response(null)).generate(request, route)).toMatchObject({ code: AiErrorCode.MalformedResponse, retryable: true });
});

test("composition preserves explicit provider USD cost without changing token counts", async () => {
  const adapter = create(async () => response(first + sse({ choices: [], usage: {
    prompt_tokens: 10, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 2, cache_write_tokens: 1 }, cost: 0,
  } }) + end));
  expect(await adapter.generate(request, route)).toMatchObject({ usage: {
    prompt_tokens: 10, completion_tokens: 3, total_tokens: 13, cost: 0,
    prompt_tokens_details: { cached_tokens: 2, cache_write_tokens: 1 },
  } });
});

test.each([
  { choices: [{ index: 0, delta: { images: [{ image_url: { url: "https://fixture.invalid/output" } }] }, finish_reason: null }] },
  { choices: [{ index: 0, delta: { content: "answer" }, logprobs: { content: [] }, finish_reason: null }] },
])("composition explicitly refuses unrepresentable response data %#", async event => {
  const adapter = create(async () => response(sse(event) + end));
  expect(await adapter.generate(request, route)).toMatchObject({ code: AiErrorCode.UnsupportedSetting, retryable: false });
});

test("composition pre-abort cannot start a request", async () => {
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  const adapter = create(async () => { calls++; return response(first + end); });
  expect(await adapter.generate(request, route, controller.signal)).toMatchObject({ code: AiErrorCode.Canceled, retryable: false });
  expect(calls).toBe(0);
});

test("cancel during credential headers cannot start a late fetch", async () => {
  const controller = new AbortController();
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  let release!: (value: Record<string, string>) => void;
  const headers = new Promise<Record<string, string>>(resolve => { release = resolve; });
  let calls = 0;
  const adapter = createSharedOpenAiBinding({ id: ConverterProtocol.OpenAi, baseUrl: "https://fixture.invalid/v1",
    nextId: () => "headers", nowSeconds: () => 0,
    headers() { entered(); return headers; },
    async fetch() { calls++; return response(first + end); },
  });
  const pending = adapter.generate(request, route, controller.signal);
  await started;
  controller.abort();
  expect(await pending).toMatchObject({ code: AiErrorCode.Canceled, retryable: false });
  release({});
  await Promise.resolve();
  expect(calls).toBe(0);
});

test("a response arriving after cancellation is still canceled once", async () => {
  const body = controlled();
  const controller = new AbortController();
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  let deliver!: (value: Response) => void;
  const fetched = new Promise<Response>(resolve => { deliver = resolve; });
  const adapter = create(async () => { entered(); return fetched; });
  const pending = adapter.generate(request, route, controller.signal);
  await started;
  controller.abort();
  expect(await pending).toMatchObject({ code: AiErrorCode.Canceled, retryable: false });
  deliver(body.response);
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(body.cancellations).toBe(1);
});

test("socket failure after content keeps the existing unreachable classification", async () => {
  let source!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({ start(controller) { source = controller; } });
  source.enqueue(new TextEncoder().encode(first));
  const adapter = create(async () => new Response(stream, { headers: { "content-type": "text/event-stream" } }));
  const items = [];
  for await (const item of adapter.stream(request, route)) {
    items.push(item);
    if ("chunk" in item) source.error(Object.assign(new Error("fixture socket failure"), { code: "ECONNRESET" }));
  }
  expect(items).toHaveLength(2);
  expect(items.at(-1)).toMatchObject({ code: AiErrorCode.Unreachable, retryable: true });
});

test("coalesced SSE read publishes raw stop only with its terminal chunk", async () => {
  const adapter = create(async () => response(sse(
    { choices: [{ index: 0, delta: { content: "first" }, finish_reason: null }] },
    { choices: [{ index: 0, delta: { content: "second" }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "stop", native_finish_reason: "end_turn" }] }, "[DONE]",
  )));
  const pieces = await collect(adapter.stream(request, route));
  expect(pieces).toHaveLength(3);
  expect(pieces[0]).toMatchObject({ chunk: { choices: [{ delta: { content: "first" } }] } });
  expect(pieces[1]).toMatchObject({ chunk: { choices: [{ delta: { content: "second" } }] } });
  expect(pieces[0]).not.toHaveProperty("providerStop");
  expect(pieces[1]).not.toHaveProperty("providerStop");
  expect(pieces[2]).toMatchObject({ providerStop: "end_turn", chunk: { choices: [{ finish_reason: "stop" }] } });
});

test.each(["binding result", "chat turn", "chat events"] as const)("native finish survives shared %s", async mode => {
  const adapter = create(async () => response(sse(
    { choices: [{ index: 0, delta: { content: "answer" }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "stop", native_finish_reason: "eos" }] },
    { choices: [], usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } }, "[DONE]",
  )));
  if (mode === "binding result") {
    expect(await adapter.generate(request, route)).toMatchObject({
      providerStopReason: "eos", choices: [{ finish_reason: "stop" }],
      usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
    });
  } else if (mode === "chat turn") {
    expect(await chatTurn(adapter, request, route)).toMatchObject({
      providerStopReason: "eos", stopReason: AiStopReason.EndTurn,
      usage: { inputTokens: 3, outputTokens: 2 },
    });
  } else {
    const events = [];
    for await (const event of chatEvents(adapter, request, route)) events.push(event);
    expect(events.some(isAiCallError)).toBe(false);
    expect(events.filter(event => "kind" in event && event.kind === "message_stop"))
      .toMatchObject([{ providerStopReason: "eos", stopReason: AiStopReason.EndTurn }]);
    expect(events.filter(event => "message" in event && "stopReason" in event)).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({
      providerStopReason: "eos", stopReason: AiStopReason.EndTurn,
      usage: { inputTokens: 3, outputTokens: 2 },
    });
  }
});
