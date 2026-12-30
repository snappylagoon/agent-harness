import { describe, expect, test } from "bun:test";

import { SharedAiBinding } from "@agent-harness/core/BindingComposition";
import { createReplayProvider } from "@snappylagoon/ai/testing";
import type { GenerationEvent } from "@snappylagoon/ai/contracts";
import { defaultClient } from "@agent-harness/core/bindings/Defaults";
import { AiClient } from "@agent-harness/core/Client";
import { ManualClock } from "@agent-harness/core/Clock";
import { BINDING_SHAPE_CHAT } from "@agent-harness/core/Execution";
import type { ChatRoute, ChatStreamItem, IAiBinding } from "@agent-harness/core/Execution";
import { ChatFinishReason } from "@agent-harness/core/converters/Converter";
import type { ChatRequest, ChatResult, ChatStreamChunk } from "@agent-harness/core/converters/Converter";
import { AiCallErrorKind } from "@agent-harness/core/Errors";
import { AiStopReason, aiCallError, isAiCallError } from "@agent-harness/core/generation/Result";
import { InMemoryCatalogue } from "@agent-harness/core/models/Catalogue";
import { SEED } from "@agent-harness/core/models/CatalogueContract";

const choice = (message: Record<string, unknown>, finish: string = ChatFinishReason.Stop) => ({ index: 0, finish_reason: finish, message: { role: "assistant", ...message } });
const answer = (text: string): ChatResult =>
  ({
    id: "r",
    object: "chat.completion",
    created: 0,
    model: "m",
    choices: [choice({ content: text })],
    usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
  }) as ChatResult;
const chunk = (delta: Record<string, unknown>, finish: string | null = null, usage?: Record<string, number>): ChatStreamChunk =>
  ({ id: "r", object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta, finish_reason: finish }], ...(usage === undefined ? {} : { usage }) }) as ChatStreamChunk;

class Chat implements IAiBinding {
  readonly shape = BINDING_SHAPE_CHAT;
  readonly requests: ChatRequest[] = [];
  readonly routes: ChatRoute[] = [];
  constructor(private readonly script: (call: number) => ChatResult | ChatStreamItem[] | ReturnType<typeof aiCallError>) {}

  async generate(request: ChatRequest, route: ChatRoute): Promise<ChatResult | ReturnType<typeof aiCallError>> {
    this.requests.push(request);
    this.routes.push(route);
    const out = this.script(this.requests.length - 1);
    return Array.isArray(out) ? aiCallError({ kind: AiCallErrorKind.Request, code: "script", message: "a stream script for a call", retryable: false }) : out;
  }

  async *stream(request: ChatRequest, route: ChatRoute): AsyncGenerator<ChatStreamItem> {
    this.requests.push(request);
    this.routes.push(route);
    const out = this.script(this.requests.length - 1);
    if (Array.isArray(out)) {
      yield* out;
    } else {
      yield (isAiCallError(out) ? out : { chunk: chunk({ content: "never" }) }) as ChatStreamItem;
    }
  }
}

const catalogue = () => new InMemoryCatalogue(SEED);
const A = "cloud-a:a.sonnet-v1:0";
const ASK = { maxOutputTokens: 100 };

const fail = (retryable: boolean) => aiCallError({ kind: retryable ? AiCallErrorKind.Transport : AiCallErrorKind.Request, code: "down", message: "down", retryable });
const clientOf = (binding: Chat) => new AiClient(catalogue(), () => binding, { clock: new ManualClock() });

describe("the client calls a chat binding through the chat shape", () => {
  test.each([false, true])("Flash dispatch evidence records adapted effort (stream=%s)", async (stream) => {
    const binding = new Chat(() => stream ? [
      { chunk: chunk({ content: "hi" }) },
      { chunk: chunk({}, ChatFinishReason.Stop, { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 }) },
    ] : answer("hi"));
    const client = new AiClient(defaultClient().catalogue, () => binding);
    const result = await client.text("deepseek:deepseek-flash", "hello", { ...ASK, reasoning: "medium", stream });
    expect(binding.requests[0]?.reasoning?.effort).toBe("high");
    expect(result).toMatchObject({ dispatchedRequest: { model: "deepseek:deepseek-flash", reasoning: "high" } });
  });

  test("the binding is sent a ChatRequest for the wire model and a route naming it, and the answer is mapped back", async () => {
    const binding = new Chat(() => answer("hi"));
    const result = await clientOf(binding).text(A, "hello", { maxOutputTokens: 50 });
    if (isAiCallError(result)) throw new Error(result.message);
    expect(binding.requests[0]).toMatchObject({ model: "a.sonnet-v1:0", max_completion_tokens: 50, messages: [{ role: "user", content: "hello" }] });
    expect(binding.routes[0]).toMatchObject({ model: { provider: "p", id: "a.sonnet-v1:0" }, requireParameters: false });
    expect(result).toMatchObject({ stopReason: AiStopReason.EndTurn, usage: { inputTokens: 3, outputTokens: 2 } });
  });

  test("a stream's chunks are assembled into the deltas and the terminal value", async () => {
    const binding = new Chat(() => [
      { chunk: chunk({ role: "assistant", content: "he" }) },
      { chunk: chunk({ content: "llo" }) },
      { chunk: chunk({}, ChatFinishReason.Stop, { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 }) },
    ]);
    const events = [];
    for await (const event of clientOf(binding).text(A, "hi", { ...ASK, stream: true })) {
      events.push(event);
    }
    expect(events.at(-1)).toMatchObject({ stopReason: AiStopReason.EndTurn, message: { content: [{ kind: "text", text: "hello" }] } });
    expect(events.filter((event) => "kind" in event && (event as { kind: string }).kind === "text")).toHaveLength(2);
  });

  test.each([
    ["a retryable failure falls to the next offering", true, ["a.sonnet-v1:0", "sonnet"]],
    ["a failure that is not retryable is the answer", false, ["a.sonnet-v1:0"]],
  ])("a card's offerings: %s", async (_name, retryable, tried) => {
    const binding = new Chat((call) => (call === 0 ? fail(retryable) : answer("second")));
    const result = await clientOf(binding).text("sonnet", "hi", ASK);
    expect(binding.requests.map((request) => request.model)).toEqual(tried);
    expect(isAiCallError(result)).toBe(!retryable);
    if (!retryable) expect(result).not.toHaveProperty("dispatchedRequest");
    else expect(result).toMatchObject({ dispatchedRequest: { model: "cloud-b:sonnet" } });
  });

  test.each([
    [false, "partial"], [true, "partial"],
    [false, "observer usage"], [true, "observer usage"],
    [false, "before output"], [true, "before output"],
  ] as const)("fallback respects observable work (stream=%s, %s)", async (stream, mode) => {
    const events: GenerationEvent[] = mode === "partial" ? [{ type: "text_delta", index: 0, text: "partial" }]
      : mode === "observer usage" ? [{ type: "usage", usage: { inputTokens: 0 } }] : [];
    events.push({ type: "error", error: { code: "unavailable", message: "fixture", retryable: true } });
    const observed: unknown[] = [];
    const first = new SharedAiBinding({ provider: createReplayProvider("p", events), attempts: 1,
      nextId: () => "fallback-fixture", nowSeconds: () => 0, onUsage: value => observed.push(value),
    });
    const second = new Chat(() => stream ? [{ chunk: chunk({ content: "second" }, ChatFinishReason.Stop, { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 }) }] : answer("second"));
    const client = new AiClient(catalogue(), provider => provider.id === "cloud-a" ? first : second, { clock: new ManualClock() });
    const result = await client.text("sonnet", "hi", { ...ASK, stream });
    expect(second.requests).toHaveLength(mode === "before output" ? 1 : 0);
    expect(isAiCallError(result)).toBe(mode !== "before output");
    if (mode === "observer usage") {
      expect(observed).toStrictEqual([{ inputTokens: 0 }]);
      expect(result).toHaveProperty("usageSnapshot", { inputTokens: 0 });
    }
    if (mode === "partial") expect(result).toHaveProperty("partial.content", expect.arrayContaining([expect.objectContaining({ text: "partial" })]));
  });

  test("provider.only narrows the offerings", async () => {
    const binding = new Chat(() => fail(true));
    await clientOf(binding).text("sonnet", "hi", { ...ASK, provider: { only: ["cloud-b"] } });
    expect(binding.requests.map((request) => request.model)).toEqual(["sonnet"]);
  });

  test("allow_fallbacks false keeps the first offering only", async () => {
    const binding = new Chat(() => fail(true));
    expect(await clientOf(binding).text("sonnet", "hi", { ...ASK, provider: { allow_fallbacks: false } })).toMatchObject({ retryable: true });
    expect(binding.requests).toHaveLength(1);
  });

  test("require_parameters reaches the route", async () => {
    const binding = new Chat(() => answer("hi"));
    await clientOf(binding).text(A, "hi", { ...ASK, provider: { require_parameters: true } });
    expect(binding.routes[0]?.requireParameters).toBe(true);
  });

  test("what the converter dropped is on the generation", async () => {
    const binding = new Chat(() => answer("hi"));
    const generate = binding.generate.bind(binding);
    binding.generate = async (request, route) => {
      route.onReport?.({ dropped: [{ field: "top_k", reason: "no such parameter" }], emulated: [], adjusted: [] });
      return generate(request, route);
    };
    const result = await clientOf(binding).text(A, "hi", ASK);
    expect(result).toMatchObject({ dropped: [{ field: "top_k", reason: "no such parameter" }] });
  });

  test("an unknown card is no_route", async () => {
    expect(await clientOf(new Chat(() => answer("x"))).text("nothing", "hi", ASK)).toMatchObject({ code: "no_route" });
  });
});
