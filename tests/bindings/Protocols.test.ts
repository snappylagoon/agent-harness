import { describe, expect, test } from "bun:test";

import { AnthropicBinding } from "@agent-harness/core/bindings/anthropic/Binding";
import { GoogleBinding } from "@agent-harness/core/bindings/google/Binding";
import type { FetchFunction, HttpBindingOptions } from "@agent-harness/core/bindings/http/HttpBinding";
import { OpenAiBinding } from "@agent-harness/core/bindings/openai/Binding";
import { OpenRouterBinding } from "@agent-harness/core/bindings/openrouter/Binding";
import { ManualClock } from "@agent-harness/core/Clock";
import { anthropicConverter } from "@agent-harness/core/converters/anthropic";
import type { ChatRequest, ProviderConverter } from "@agent-harness/core/converters/Converter";
import { geminiConverter } from "@agent-harness/core/converters/gemini";
import { createOpenAiConverter } from "@agent-harness/core/converters/openai";
import { OpenAiFlavour } from "@agent-harness/core/converters/openai/OpenAiWire";
import { ConverterProtocol } from "@agent-harness/core/converters/Registry";
import type { IAiBinding } from "@agent-harness/core/Execution";
import { isAiCallError } from "@agent-harness/core/generation/Result";
import { AiCallErrorKind } from "@agent-harness/core/Errors";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";

import { REQUEST, collect, fakeFetch, hangingFetch, providerOf, routeOf, sse, sseFetch, textOf } from "./Support";

// One behaviour per test, each over the four protocols: the binding is transport and the converter, so what is checked here is what
// goes on the wire and what comes back, with a stand-in `fetch` (no network, no real key).

type Case = {
  readonly name: string;
  readonly protocol: string;
  readonly model: string;
  readonly build: (options: HttpBindingOptions) => IAiBinding;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly converter: ProviderConverter<any, any, any, any>;
  readonly base: string;
  readonly path: string;
  readonly streamPath: string;
  readonly authHeader: string;
  readonly authValue: string;
  readonly answer: unknown;
  readonly stream: string;
  /** A 429 body and the `error_type` it maps to. */
  readonly throttle: unknown;
  readonly invalid: unknown;
};

const usage = { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 };
const chunk = (delta: unknown, finish: string | null = null): unknown => ({ id: "c1", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] });
const openAiAnswer = { id: "c1", object: "chat.completion", created: 1, model: "m", choices: [{ index: 0, message: { role: "assistant", content: "Hi" }, finish_reason: "stop" }], usage };
const openAiStream = sse(chunk({ role: "assistant", content: "H" }), chunk({ content: "i" }), chunk({}, "stop"), { id: "c1", object: "chat.completion.chunk", created: 1, model: "m", choices: [], usage }, "[DONE]");

const CASES: readonly Case[] = [
  {
    name: "openai",
    protocol: ConverterProtocol.OpenAi,
    model: "gpt-x",
    build: (options) => new OpenAiBinding(options),
    converter: createOpenAiConverter({ flavour: OpenAiFlavour.OpenAi }),
    base: "https://llm.test/v1",
    path: "/v1/chat/completions",
    streamPath: "/v1/chat/completions",
    authHeader: "authorization",
    authValue: "Bearer sk-test",
    answer: openAiAnswer,
    stream: openAiStream,
    throttle: { error: { message: "slow down", type: "rate_limit_error", code: "rate_limit_exceeded" } },
    invalid: { error: { message: "maximum context length is 8192 tokens", code: "context_length_exceeded" } },
  },
  {
    name: "openrouter",
    protocol: ConverterProtocol.OpenRouter,
    model: "vendor/model",
    build: (options) => new OpenRouterBinding(options),
    converter: createOpenAiConverter({ flavour: OpenAiFlavour.OpenRouter }),
    base: "https://llm.test/v1",
    path: "/v1/chat/completions",
    streamPath: "/v1/chat/completions",
    authHeader: "authorization",
    authValue: "Bearer sk-test",
    answer: openAiAnswer,
    stream: openAiStream,
    throttle: { error: { code: 429, message: "slow down", metadata: { error_type: "rate_limit_exceeded" } } },
    invalid: { error: { code: 400, message: "too long", metadata: { error_type: "context_length_exceeded" } } },
  },
  {
    name: "anthropic",
    protocol: ConverterProtocol.AnthropicMessages,
    model: "claude-sonnet-4-6",
    build: (options) => new AnthropicBinding(options),
    converter: anthropicConverter,
    base: "https://llm.test",
    path: "/v1/messages",
    streamPath: "/v1/messages",
    authHeader: "x-api-key",
    authValue: "sk-test",
    answer: { id: "msg_1", type: "message", role: "assistant", model: "m", content: [{ type: "text", text: "Hi" }], stop_reason: "end_turn", usage: { input_tokens: 3, output_tokens: 1 } },
    stream: sse(
      { event: "message_start", data: { type: "message_start", message: { id: "msg_1", model: "m", usage: { input_tokens: 3, output_tokens: 0 } } } },
      { event: "content_block_start", data: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } },
      { event: "content_block_delta", data: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "H" } } },
      { event: "content_block_delta", data: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "i" } } },
      { event: "content_block_stop", data: { type: "content_block_stop", index: 0 } },
      { event: "message_delta", data: { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } } },
      { event: "message_stop", data: { type: "message_stop" } },
    ),
    throttle: { type: "error", error: { type: "rate_limit_error", message: "slow down" } },
    invalid: { type: "error", error: { type: "invalid_request_error", message: "prompt is too long: 300000 tokens > 200000 maximum" } },
  },
  {
    name: "google",
    protocol: ConverterProtocol.GeminiGenerateContent,
    model: "gemini-2.5-pro",
    build: (options) => new GoogleBinding(options),
    converter: geminiConverter,
    base: "https://llm.test/v1",
    path: "/v1/models/gemini-2.5-pro:generateContent",
    streamPath: "/v1/models/gemini-2.5-pro:streamGenerateContent",
    authHeader: "x-goog-api-key",
    authValue: "sk-test",
    answer: { candidates: [{ content: { role: "model", parts: [{ text: "Hi" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 1, totalTokenCount: 4 } },
    stream: sse(
      { candidates: [{ content: { role: "model", parts: [{ text: "H" }] } }] },
      { candidates: [{ content: { role: "model", parts: [{ text: "i" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 1, totalTokenCount: 4 } },
    ),
    throttle: { error: { code: 429, message: "slow down", status: "RESOURCE_EXHAUSTED" } },
    invalid: { error: { code: 400, message: "The input token count exceeds the maximum number of tokens allowed 1048576.", status: "INVALID_ARGUMENT" } },
  },
];

const KEY = "sk-test";

function make(one: Case, fetch: FetchFunction, extra: Partial<HttpBindingOptions> = {}): IAiBinding & { generate: NonNullable<IAiBinding["generate"]> } {
  return one.build({ baseUrl: one.base, apiKey: KEY, fetch, attempts: 3, clock: new ManualClock(), ...extra }) as IAiBinding & { generate: NonNullable<IAiBinding["generate"]> };
}

const route = (one: Case) => routeOf(providerOf(one.protocol), one.model);

/** What the converter makes of `REQUEST` for this model: the bytes the binding must send. */
function expectedBody(one: Case, request: ChatRequest, stream: boolean): string {
  const converted = one.converter.toProviderRequest({ ...request, stream }, { model: { provider: one.protocol, id: one.model }, policy: { requireParameters: false }, media: new Map(), ids: { next: (prefix: string) => prefix } });
  if (!converted.ok) {
    throw new Error(converted.error.message);
  }
  return JSON.stringify(converted.value.body);
}

describe.each(CASES.map((one) => [one.name, one] as const))("the %s binding", (_name, one) => {
  test("a call sends the converter's bytes, with the key in the provider's header", async () => {
    const { fetch, sent } = fakeFetch({ json: one.answer });
    await make(one, fetch).generate(REQUEST, route(one));
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toBe(expectedBody(one, REQUEST, false));
    expect(sent[0]?.url).toBe(`https://llm.test${one.path}`);
    expect(sent[0]?.headers[one.authHeader]).toBe(one.authValue);
  });

  test("a call's answer is the chat result", async () => {
    const { fetch } = fakeFetch({ json: one.answer });
    const result = await make(one, fetch).generate(REQUEST, route(one));
    expect(isAiCallError(result)).toBe(false);
    if (!isAiCallError(result)) {
      expect(result.choices[0]?.message.content).toBe("Hi");
      expect(result.usage).toMatchObject({ prompt_tokens: 3, completion_tokens: 1 });
    }
  });

  test("a stream asks for events and decodes them, even when a read ends inside a line", async () => {
    const { fetch, sent } = sseFetch(one.stream);
    const items = await collect(make(one, fetch).stream(REQUEST, route(one)));
    expect(sent[0]?.body).toBe(expectedBody(one, REQUEST, true));
    expect(sent[0]?.url).toContain(one.streamPath);
    expect(textOf(items)).toMatchObject({ text: "Hi", error: undefined, finish: "stop" });
  });

  test("a stream that ends before its finish is an error, never a quiet success", async () => {
    const cut = one.stream.slice(0, one.stream.indexOf("\n\n") + 2);
    const { fetch } = sseFetch(cut);
    const items = await collect(make(one, fetch, { attempts: 1 }).stream(REQUEST, route(one)));
    expect(textOf(items).error).toBeDefined();
  });

  test("a 400 is the chat error kind it says, not retried", async () => {
    const { fetch, sent } = fakeFetch({ status: 400, json: one.invalid });
    const result = await make(one, fetch).generate(REQUEST, route(one));
    expect(isAiCallError(result) && [result.code, result.errorType, result.status, result.retryable]).toEqual([AiErrorCode.ContextOverflow, "context_length_exceeded", 400, false]);
    expect(sent).toHaveLength(1);
  });

  test("a 429 is retried with a backoff, then the answer arrives", async () => {
    const clock = new ManualClock();
    const { fetch, sent } = fakeFetch({ status: 429, json: one.throttle }, { json: one.answer });
    const result = await make(one, fetch, { clock }).generate(REQUEST, route(one));
    expect(isAiCallError(result)).toBe(false);
    expect(sent).toHaveLength(2);
    expect(clock.sleeps).toHaveLength(1);
  });

  test("a 503 is retried as many times as the attempts, and the last error is the result", async () => {
    const { fetch, sent } = fakeFetch({ status: 503, text: "unavailable" });
    const result = await make(one, fetch, { attempts: 3 }).generate(REQUEST, route(one));
    expect(sent).toHaveLength(3);
    expect(isAiCallError(result) && [result.kind, result.status, result.retryable]).toEqual([AiCallErrorKind.Transport, 503, true]);
  });

  test("a stream that fails to open on a 429 is opened again before anything was delivered", async () => {
    const { fetch, sent } = fakeFetch({ status: 429, json: one.throttle }, { text: one.stream });
    const items = await collect(make(one, fetch).stream(REQUEST, route(one)));
    expect(sent).toHaveLength(2);
    expect(textOf(items).error).toBeUndefined();
  });

  test("aborting stops the stream and the request", async () => {
    // the stream up to the first event that carries text, then silence until the abort
    const { fetch, sent } = hangingFetch(one.stream.slice(0, one.stream.indexOf("\n\n", one.stream.indexOf('"H"')) + 2));
    const controller = new AbortController();
    const items: unknown[] = [];
    for await (const item of make(one, fetch).stream(REQUEST, route(one), controller.signal)) {
      items.push(item);
      controller.abort();
    }
    expect(sent[0]?.signal?.aborted).toBe(true);
    expect(items.every((item) => !isAiCallError(item))).toBe(true);
  });

  test("a call with a signal already aborted is a canceled error, not a retry", async () => {
    const { fetch, sent } = hangingFetch("");
    const controller = new AbortController();
    controller.abort();
    const result = await make(one, fetch).generate(REQUEST, route(one), controller.signal);
    expect(isAiCallError(result) && result.code).toBe(AiErrorCode.Canceled);
    expect(sent).toHaveLength(1);
  });

  test("the key is read from the provider's credential at each call", async () => {
    const { fetch, sent } = fakeFetch({ json: one.answer });
    let reads = 0;
    const binding = make(one, fetch, { apiKey: async () => `sk-${(reads += 1)}` });
    await binding.generate(REQUEST, route(one));
    await binding.generate(REQUEST, route(one));
    expect(reads).toBe(2);
    expect(sent.map((call) => call.headers[one.authHeader])).toHaveLength(2);
  });
});

describe.each(CASES.filter((one) => one.name !== "openai").map((one) => [one.name, one] as const))("the %s binding without a key", (_name, one) => {
  test("is refused before any request", async () => {
    const { fetch, sent } = fakeFetch({ json: one.answer });
    const binding = one.build({ baseUrl: one.base, fetch, clock: new ManualClock() });
    const result = await binding.generate?.(REQUEST, route(one));
    expect(isAiCallError(result) && result.code).toBe(AiErrorCode.AuthNotConfigured);
    expect(sent).toHaveLength(0);
  });
});

describe("the OpenAI-compatible binding without a key", () => {
  test("sends no authorization header (a local server needs none)", async () => {
    const one = CASES[0] as Case;
    const { fetch, sent } = fakeFetch({ json: one.answer });
    await one.build({ baseUrl: one.base, fetch, clock: new ManualClock() }).generate?.(REQUEST, route(one));
    expect(sent[0]?.headers["authorization"]).toBeUndefined();
  });
});
