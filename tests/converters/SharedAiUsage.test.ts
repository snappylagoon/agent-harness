import { expect, test } from "bun:test";
import type { GenerationEvent, TokenUsage } from "@snappylagoon/ai/contracts";
import { createReplayProvider } from "@snappylagoon/ai/testing";
import { SharedAiBinding, createSharedOpenAiBinding } from "@agent-harness/core/BindingComposition";
import { chatEvents, chatTurn } from "@agent-harness/core/ChatCall";
import { AiCallErrorSchema } from "@agent-harness/core/Errors";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { isAiCallError } from "@agent-harness/core/generation/Result";
import { ConverterProtocol } from "@agent-harness/core/converters/Registry";
import type { ChatRequest } from "@agent-harness/core/converters/Converter";
import { collect, providerOf, routeOf, sse } from "../bindings/Support";

const protocol = ConverterProtocol.OpenAi;
const route = routeOf(providerOf(protocol), "m");
const request: ChatRequest = { model: "m", messages: [{ role: "user", content: "hello" }] };
const identity = { nextId: () => "usage-fixture", nowSeconds: () => 0 };
const failure: GenerationEvent = { type: "error", error: { code: "unavailable", message: "fixture", retryable: true } };
const finish: GenerationEvent = { type: "finish", reason: "stop" };
const snapshots: TokenUsage[] = [{ inputTokens: 0 }, { estimatedCost: { amount: 0.125, currency: "USD" } }];

for (const snapshot of snapshots) {
  for (const ending of ["success", "error", "cancel"] as const) {
    test(`retains ${JSON.stringify(snapshot)} on ${ending} without inventing totals`, async () => {
      let calls = 0;
      const observed: TokenUsage[] = [];
      const controller = new AbortController();
      const replay = createReplayProvider(protocol, [
        { type: "text_delta", index: 0, text: "answer" },
        { type: "usage", usage: snapshot }, ending === "error" ? failure : finish,
      ]);
      const binding = new SharedAiBinding({ ...identity, attempts: 3,
        provider: { ...replay, stream(request, options) { calls++; return replay.stream(request, options); } },
        onUsage: value => { observed.push(value); if (ending === "cancel") controller.abort(); },
      });
      const result = await binding.generate(request, route, controller.signal);
      expect(result.usageSnapshot).toStrictEqual(snapshot);
      expect(observed).toStrictEqual([snapshot]);
      expect(calls).toBe(1);
      expect(result).not.toHaveProperty("usage");
      if (ending !== "success") {
        expect(isAiCallError(result)).toBe(true);
        expect(AiCallErrorSchema.parse(result).usageSnapshot).toStrictEqual(snapshot);
        if (ending === "cancel") expect(result).toHaveProperty("code", AiErrorCode.Canceled);
      }
    });
  }
}

test("summary before an error preserves cost-only usage without an observer or retry", async () => {
  let calls = 0;
  const snapshot = snapshots[1]!;
  const replay = createReplayProvider(protocol, [{ type: "usage", usage: snapshot }, failure]);
  const binding = new SharedAiBinding({ ...identity, provider: { ...replay,
    stream(request, options) { calls++; return replay.stream(request, options); },
  } });
  const items = await collect(binding.stream(request, route));
  expect(items).toHaveLength(2);
  expect(items[0]).toMatchObject({ usageSnapshot: snapshot, chunk: { choices: [] } });
  expect(items[0]).not.toHaveProperty("chunk.usage");
  expect(items[1]).toMatchObject({ usageSnapshot: snapshot, partial: null });
  expect(calls).toBe(1);
});

test("complete wire projection and normalized snapshot represent one charge through chat boundaries", async () => {
  const snapshot = { inputTokens: 7, outputTokens: 5, cacheReadTokens: 2, cacheWriteTokens: 1, estimatedCost: { amount: 0, currency: "USD" } };
  const binding = new SharedAiBinding({ ...identity, provider: createReplayProvider(protocol, [
    { type: "text_delta", index: 0, text: "answer" },
    { type: "usage", usage: { inputTokens: 9, outputTokens: 2 } },
    { type: "usage", usage: snapshot }, finish,
  ]) });
  const turn = await chatTurn(binding, request, route);
  expect(turn).toMatchObject({ usageSnapshot: snapshot, usage: { inputTokens: 7, outputTokens: 5, cacheReadTokens: 2, cacheWriteTokens: 1, cost: 0 } });
  const events = [];
  for await (const event of chatEvents(binding, request, route)) events.push(event);
  expect(events.filter(event => "kind" in event && event.kind === "usage")).toHaveLength(1);
  expect(events.at(-1)).toMatchObject({ usageSnapshot: snapshot, usage: { inputTokens: 7, outputTokens: 5, cacheReadTokens: 2, cacheWriteTokens: 1, cost: 0 } });
});

test("chat boundaries retain partial zero counts separately from the legacy zero-filled view", async () => {
  const binding = new SharedAiBinding({ ...identity, provider: createReplayProvider(protocol, [
    { type: "text_delta", index: 0, text: "answer" }, { type: "usage", usage: { inputTokens: 0 } }, finish,
  ]) });
  expect((await chatTurn(binding, request, route)).usageSnapshot).toStrictEqual({ inputTokens: 0 });
  const events = [];
  for await (const event of chatEvents(binding, request, route)) events.push(event);
  expect(events.at(-1)).toHaveProperty("usageSnapshot", { inputTokens: 0 });
});

test("foreign-currency usage still requires an explicit observer and survives the refusal", async () => {
  const snapshot = { estimatedCost: { amount: 0, currency: "EUR" } };
  const binding = new SharedAiBinding({ ...identity, provider: createReplayProvider(protocol, [{ type: "usage", usage: snapshot }, finish]) });
  expect(await binding.generate(request, route)).toMatchObject({ status: 400, retryable: false, usageSnapshot: snapshot });
});

for (const usage of [{ prompt_tokens: 0 }, { cost: 0 }]) {
  test(`HTTP terminal failure retains ${JSON.stringify(usage)} before conversion`, async () => {
    let calls = 0;
    const binding = createSharedOpenAiBinding({ ...identity, id: protocol, baseUrl: "https://fixture.invalid/v1",
      fetch: async () => {
        calls++;
        return new Response(sse({ choices: [], usage }, { error: { code: "fixture_failure", message: "fixture" } }),
          { headers: { "content-type": "text/event-stream" } });
      },
    });
    const result = await binding.generate(request, route);
    expect(isAiCallError(result)).toBe(true);
    expect(result.usageSnapshot).toStrictEqual("cost" in usage ? { estimatedCost: { amount: 0, currency: "USD" } } : { inputTokens: 0 });
    expect(calls).toBe(1);
  });
}
