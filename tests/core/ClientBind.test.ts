import { describe, expect, test } from "bun:test";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { AiClient } from "@agent-harness/core/Client";
import { ManualClock } from "@agent-harness/core/Clock";
import { BINDING_SHAPE_CHAT, checkChat } from "@agent-harness/core/Execution";
import type { ChatRoute, ChatStreamItem, EmbedRequest, IAiBinding } from "@agent-harness/core/Execution";
import { toChatRequest } from "@agent-harness/core/converters/Chat";
import type { ChatRequest, ChatResult, ChatStreamChunk } from "@agent-harness/core/converters/Converter";
import type { AiCallStarted } from "@agent-harness/core/generation/Call";
import { AiTurnSchema, AiStopReason, aiCallError, isAiCallError } from "@agent-harness/core/generation/Result";
import type { AiTurn } from "@agent-harness/core/generation/Result";
import { AiReasoningEffort, AiResolvedTextSettingsSchema } from "@agent-harness/core/generation/Settings";
import type { AiResolvedEmbeddingSettings, AiResolvedTextSettings } from "@agent-harness/core/generation/Settings";
import { embeddingSelection, textSelection } from "@agent-harness/core/generation/Selection";
import type { AiStreamEvent } from "@agent-harness/core/generation/Streaming";
import { countingIds } from "@agent-harness/core/Ids";
import { AiFileMedium } from "@agent-harness/core/Media";
import { AiMessageSchema, AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import {
  AiModelDefaultsSchema,
  AiProviderModelSchema,
  AiProviderSchema,
  InMemoryCatalogue,
  modelSettingsOf,
} from "@agent-harness/core/models/Catalogue";
import type { IAiCatalogue } from "@agent-harness/core/models/Catalogue";
import {
  multimodalInTextOut,
  reasoningFromEfforts,
  textInEmbeddingOut,
  textInTextOut,
} from "@agent-harness/core/models/Capabilities";
import { AiToolSchema } from "@agent-harness/core/ToolDefinition";

const usage = { inputTokens: 1, outputTokens: 2 };

const chunk = (delta: Record<string, unknown>, finish: string | null = null, usageOf?: Record<string, number>): ChatStreamChunk =>
  ({ id: "r", object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta, finish_reason: finish }], ...(usageOf === undefined ? {} : { usage: usageOf }) }) as ChatStreamChunk;

class FakeBinding implements IAiBinding {
  readonly shape = BINDING_SHAPE_CHAT;
  readonly requests: ChatRequest[] = [];
  readonly embeds: EmbedRequest[] = [];

  async generate(request: ChatRequest): Promise<ChatResult> {
    this.requests.push(request);
    return {
      id: "r",
      object: "chat.completion",
      created: 0,
      model: "m",
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "answer" } }],
      usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
    } as ChatResult;
  }

  async *stream(request: ChatRequest, _route: ChatRoute): AsyncGenerator<ChatStreamItem> {
    this.requests.push(request);
    yield { chunk: chunk({ role: "assistant", content: "ans" }) };
    yield { chunk: chunk({ content: "wer" }) };
    yield { chunk: chunk({}, "stop", { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 }) };
  }

  async embed(request: EmbedRequest): Promise<AiTurn> {
    this.embeds.push(request);
    return AiTurnSchema.parse({
      message: { role: AiRole.ASSISTANT, content: request.inputs.map(() => ({ kind: "embedding", vector: [1, 2] })) },
      stopReason: AiStopReason.EndTurn,
      usage,
    });
  }
}

const provider = AiProviderSchema.parse({ id: "fake", protocol: "p" });

const textModel = AiProviderModelSchema.parse({
  providerId: "fake",
  id: "chat:1",
  settings: modelSettingsOf(
    multimodalInTextOut({
      modalities: [AiFileMedium.Image],
      contextTokens: 100_000,
      outputTokens: 8000,
      reasoning: reasoningFromEfforts([AiReasoningEffort.Low, AiReasoningEffort.High]),
    }),
    { defaults: AiModelDefaultsSchema.parse({ maxOutputTokens: 1000, temperature: 0.3, reasoning: "low" }) },
  ),
});

const bareModel = AiProviderModelSchema.parse({
  providerId: "fake",
  id: "bare",
  settings: modelSettingsOf(textInTextOut({ contextTokens: 1000, outputTokens: 300, sampling: false, tools: false, streaming: false })),
});

const embedModel = AiProviderModelSchema.parse({
  providerId: "fake",
  id: "embed",
  settings: modelSettingsOf(textInEmbeddingOut({ inputTokens: 512, dimensions: [256, 1024], inputsPerCall: 2, purposes: false }), {
    defaults: AiModelDefaultsSchema.parse({ dimensions: 256 }),
  }),
});

const setup = (catalogue?: IAiCatalogue) => {
  const binding = new FakeBinding();
  const clock = new ManualClock();
  const client = new AiClient(
    catalogue ?? new InMemoryCatalogue({ providers: [provider], providerModels: [textModel, bareModel, embedModel] }),
    () => binding,
    { clock, ids: countingIds("m") },
  );
  return { binding, client };
};

const text = (settings: AiResolvedTextSettings | unknown): AiResolvedTextSettings => {
  expect(isAiCallError(settings)).toBe(false);
  return settings as AiResolvedTextSettings;
};

describe("AiClient.bind", () => {
  test("resolves the model and fills every unset knob from the model's defaults", async () => {
    const { client } = setup();
    const bound = text(await client.bind(textSelection({ model: "fake:chat:1" })));
    expect(bound).toMatchObject({
      kind: "text",
      modelId: "fake:chat:1",
      maxOutputTokens: 1000,
      temperature: 0.3,
      reasoning: "low",
    });
    expect(bound.stopSequences).toEqual([]);
  });

  test("a knob the selection sets stays, and the rest come from the defaults", async () => {
    const { client } = setup();
    const bound = text(await client.bind(textSelection({ model: "fake:chat:1", temperature: 0.9, maxOutputTokens: 50 })));
    expect(bound).toMatchObject({ temperature: 0.9, maxOutputTokens: 50, reasoning: "low" });
    expect(bound.topP).toBeUndefined();
  });

  test("max_output_tokens falls back to the output ceiling when the model has no default", async () => {
    const { client } = setup();
    const bound = text(await client.bind(textSelection({ model: "fake:bare" })));
    expect(bound.maxOutputTokens).toBe(300);
    expect(bound.temperature).toBeUndefined();
  });

  test("the caller's own model is used when the selection names none, and the selection's wins when both are given", async () => {
    const { client } = setup();
    const fallback = text(await client.bind(textSelection({ temperature: 0.1 }), { model: "fake:chat:1" }));
    expect(fallback.modelId).toBe("fake:chat:1");
    const own = text(await client.bind(textSelection({ model: "fake:bare" }), { model: "fake:chat:1" }));
    expect(own.modelId).toBe("fake:bare");
  });

  test("no model anywhere is no_model", async () => {
    const { client } = setup();
    const bound = await client.bind(textSelection({ temperature: 0.1 }));
    expect(bound).toMatchObject({ kind: "request", code: "no_model", retryable: false });
  });

  test("an address that resolves to nothing is the catalogue's refusal, and a name that is no card is no_route", async () => {
    const { client } = setup();
    expect(await client.bind(textSelection({ model: "nowhere:x" }))).toMatchObject({ code: "unknown_provider" });
    expect(await client.bind(textSelection({ model: "fake:ghost" }))).toMatchObject({ code: "unknown_model" });
    expect(await client.bind(textSelection({ model: "no-colon" }))).toMatchObject({ code: "no_route" });
  });

  test("settings that do not add up are refused as invalid_request, never thrown", async () => {
    const { client } = setup();
    const budget = await client.bind(textSelection({ model: "fake:chat:1", reasoningBudgetTokens: 10 }));
    expect(budget).toMatchObject({ kind: "request", code: "invalid_request" });
    expect((budget as { message: string }).message).toContain("needs reasoning to be on");
  });

  test("an embedding selection binds with the model's dimensions default", async () => {
    const { client } = setup();
    const bound = (await client.bind(embeddingSelection({ model: "fake:embed" }))) as AiResolvedEmbeddingSettings;
    expect(bound).toMatchObject({ kind: "embedding", modelId: "fake:embed", dimensions: 256 });
    const set = (await client.bind(embeddingSelection({ model: "fake:embed", dimensions: 1024 }))) as AiResolvedEmbeddingSettings;
    expect(set.dimensions).toBe(1024);
  });

  test("the bound settings are what a call is refused against: a knob the model lacks stays visible", async () => {
    const { client } = setup();
    const bound = text(await client.bind(textSelection({ model: "fake:bare", temperature: 0.5 })));
    const resolved = await client.capabilities("fake:bare");
    expect(isAiCallError(resolved)).toBe(false);
    if (isAiCallError(resolved)) {
      return;
    }
    const request = toChatRequest({ messages: [aiMessageFromText(AiRole.USER, "hi")], settings: bound });
    if (!request.ok) throw new Error(request.error.message);
    const kept = checkChat(resolved, request.value);
    expect(isAiCallError(kept) ? [] : kept.report.dropped.map((entry) => entry.field)).toEqual(["temperature"]);
    expect(checkChat(resolved, request.value, { requireParameters: true })).toMatchObject({ code: "unsupported_setting" });
  });

  test("a catalogue that is down is a retryable transport error", async () => {
    const down: IAiCatalogue = {
      provider: async () => {
        throw new Error("registry down");
      },
      providers: async () => [],
      providerModel: async () => null,
      providerModels: async () => [],
      linksOf: async () => [],
      labModel: async () => null,
    };
    const { client } = setup(down);
    const bound = await client.bind(textSelection({ model: "fake:chat:1" }));
    expect(bound).toMatchObject({ kind: "transport", code: "catalogue_unavailable", retryable: true });
    expect((bound as { message: string }).message).toContain("registry down");
  });
});

describe("AiClient calls", () => {
  test("text() sends the wire id and the defaults, names the messages, and answers under a drawn id", async () => {
    const { binding, client } = setup();
    const started: AiCallStarted[] = [];
    const result = await client.text("fake:chat:1", "hello", { system: "be brief" }).onStarted((notice) => {
      started.push(notice);
    });
    expect(isAiCallError(result)).toBe(false);
    const sent = binding.requests[0]!;
    expect(sent).toMatchObject({ model: "chat:1", max_completion_tokens: 1000, temperature: 0.3, reasoning: { effort: "low" } });
    expect(sent.messages.map((message) => message.role)).toEqual(["system", "user"]);
    expect(started[0]?.request).toMatchObject({ model: "chat:1" });
    expect(started[0]).toMatchObject({ address: "fake:chat:1", providerId: "fake", wireId: "chat:1", messageId: "m-3", stream: false });
    expect((result as AiTurn).message.id).toBe("m-3");
  });

  test("a streamed call yields the deltas and ends with the same value generate returns, under the same id", async () => {
    const { client } = setup();
    const events: AiStreamEvent[] = [];
    for await (const event of client.text("fake:chat:1", "hello", { stream: true })) {
      events.push(event);
    }
    const last = events[events.length - 1] as AiTurn;
    expect(events.filter((event) => "kind" in event && (event as { kind: string }).kind === "text")).toHaveLength(2);
    expect(last.message.id).toBe("m-2");
    const direct = (await client.text("fake:chat:1", "hello")) as AiTurn;
    expect(direct.message.content).toEqual(last.message.content);
  });

  test("a caller is put on the last user message that has none, and the generation answers it", async () => {
    const { binding, client } = setup();
    const caller = AiCallerSchema.parse({ id: "person" });
    const earlier = aiMessageFromText(AiRole.USER, "first");
    const history = [earlier, aiMessageFromText(AiRole.ASSISTANT, "ok"), aiMessageFromText(AiRole.USER, "second")];
    const result = (await client.text("fake:chat:1", history, { caller })) as AiTurn;
    expect(JSON.stringify(binding.requests[0])).not.toContain("person");
    expect(result.caller?.id).toBe("person");
    expect(result.message.caller?.id).toBe("person");
  });

  test("a refusal fires error with no started, and never reaches the binding", async () => {
    const { binding, client } = setup();
    const log: string[] = [];
    const tool = AiToolSchema.parse({ name: "x", description: "d", inputSchema: { type: "object" } });
    const result = await client
      .text("fake:bare", "hi", { tools: [tool] })
      .onStarted(() => {
        log.push("started");
      })
      .onError((error) => {
        log.push(error.code);
      });
    expect(result).toMatchObject({ kind: "request", code: "unsupported_setting" });
    expect((result as { message: string }).message).toContain("model 'fake:bare' does not support: tools");
    expect(log).toEqual(["unsupported_setting"]);
    expect(binding.requests).toHaveLength(0);
  });

  test("an effort kept from another model is dropped on a model with no reasoning, and refused under require_parameters", async () => {
    const { binding, client } = setup();
    const result = (await client.text("fake:bare", "hi", { reasoning: AiReasoningEffort.Medium })) as AiTurn;
    expect(isAiCallError(result)).toBe(false);
    expect(binding.requests[0]).not.toHaveProperty("reasoning");
    expect(result.dropped?.map((entry) => entry.field)).toContain("reasoning");
    const strict = await client.text("fake:bare", "hi", { reasoning: AiReasoningEffort.Medium, provider: { require_parameters: true } });
    expect(strict).toMatchObject({ kind: "request", code: "unsupported_setting" });
    await client.text("fake:chat:1", "hi", { reasoning: AiReasoningEffort.High });
    expect(binding.requests.at(-1)).toMatchObject({ reasoning: { effort: "high" } });
  });

  test("a hint the model does not take is dropped and reported, and refused under require_parameters", async () => {
    const { binding, client } = setup();
    const result = (await client.text("fake:bare", "hi", { temperature: 0.5, topP: 0.5 })) as AiTurn;
    expect(isAiCallError(result)).toBe(false);
    expect(binding.requests[0]).not.toHaveProperty("temperature");
    expect(binding.requests[0]).not.toHaveProperty("top_p");
    expect(result.dropped?.map((entry) => entry.field)).toEqual(["temperature", "top_p"]);
    const strict = await client.text("fake:bare", "hi", { temperature: 0.5, provider: { require_parameters: true } });
    expect(strict).toMatchObject({ kind: "request", code: "unsupported_setting" });
    expect((strict as { message: string }).message).toContain("temperature");
    expect(binding.requests).toHaveLength(1);
  });

  test("a forced tool call to a model that cannot call tools is refused whatever require_parameters says", async () => {
    const { client } = setup();
    const tool = AiToolSchema.parse({ name: "x", description: "d", inputSchema: { type: "object" } });
    const result = await client.text("fake:bare", "hi", { tools: [tool], toolChoice: { any: true, name: null } });
    expect(result).toMatchObject({ kind: "request", code: "unsupported_setting" });
  });

  test("a streamed call to a model that does not stream is refused as stream", async () => {
    const { client } = setup();
    const result = await client.text("fake:bare", "hi", { stream: true });
    expect((result as { message: string }).message).toContain("stream");
  });

  test("a bad argument is invalid_request, never an exception", async () => {
    const { client } = setup();
    const unknown = await client.text("fake:chat:1", "hi", { bogus: 1 } as never);
    expect(unknown).toMatchObject({ kind: "request", code: "invalid_request" });
    const range = await client.text("fake:chat:1", "hi", { temperature: 2 });
    expect(range).toMatchObject({ code: "invalid_request" });
    const empty = await client.text("fake:chat:1", []);
    expect(empty).toMatchObject({ code: "invalid_request" });
    const notMessages = await client.text("fake:chat:1", [{ nope: true } as never]);
    expect(notMessages).toMatchObject({ code: "invalid_request" });
  });

  test("a request with an open tool call is refused before the address is resolved", async () => {
    const { binding, client } = setup();
    const tool = AiToolSchema.parse({ name: "x", description: "d", inputSchema: { type: "object" } });
    const open = AiMessageSchema.parse({
      id: "a1",
      role: AiRole.ASSISTANT,
      content: [{ kind: "tool_use", toolUseId: "t1", name: "x", input: {} }],
    });
    const built = toChatRequest({
      messages: [aiMessageFromText(AiRole.USER, "go", { id: "u1" }), open],
      tools: [tool],
      settings: AiResolvedTextSettingsSchema.parse({ modelId: "nowhere:x", maxOutputTokens: 10 }),
    });
    if (!built.ok) throw new Error(built.error.message);
    const result = await client.generate(built.value);
    expect(result).toMatchObject({ code: "invalid_request" });
    expect((result as { message: string }).message).toContain("unanswered before generate");
    expect(binding.requests).toHaveLength(0);
  });

  test("an unsupported file medium is refused as file:<medium>", async () => {
    const { client } = setup();
    const photo = AiMessageSchema.parse({
      role: AiRole.USER,
      content: [{ kind: "file", mediaType: "video/mp4", source: { kind: "uri", uri: "https://x.test/a.mp4" } }],
    });
    const result = await client.text("fake:chat:1", photo);
    expect((result as { message: string }).message).toContain("file:video");
  });

  test("generate(request) sends the caller's messages as given, with the wire model and the defaults filled", async () => {
    const { binding, client } = setup();
    const built = toChatRequest({
      messages: [aiMessageFromText(AiRole.USER, "hi")],
      settings: AiResolvedTextSettingsSchema.parse({ modelId: "fake:chat:1", maxOutputTokens: 10 }),
    });
    if (!built.ok) throw new Error(built.error.message);
    await client.generate(built.value, { caller: AiCallerSchema.parse({ id: "person" }) });
    expect(binding.requests[0]).toMatchObject({ model: "chat:1", max_completion_tokens: 10, temperature: 0.3, messages: [{ role: "user", content: "hi" }] });
    expect(binding.requests[0]).not.toHaveProperty("stream");
  });

  test("a card named in the request routes by the request's own provider and models", async () => {
    const { binding, client } = setup();
    const built = toChatRequest({
      messages: [aiMessageFromText(AiRole.USER, "hi")],
      settings: AiResolvedTextSettingsSchema.parse({ modelId: "fake:chat:1", maxOutputTokens: 10, route: { provider: { allow_fallbacks: false } } }),
    });
    if (!built.ok) throw new Error(built.error.message);
    await client.generate(built.value);
    expect(binding.requests[0]).not.toHaveProperty("provider");
    expect(binding.requests[0]).not.toHaveProperty("models");
  });

  test("embed(): one input, or a batch, one embedding call, and no stream", async () => {
    const { binding, client } = setup();
    await client.embed("fake:embed", "one");
    const sent = binding.embeds[0]!;
    expect(sent.settings).toMatchObject({ kind: "embedding", modelId: "embed", dimensions: 256 });
    expect(sent.inputs).toHaveLength(1);

    await client.embed("fake:embed", ["a", "b"]);
    expect(binding.embeds[1]!.inputs).toHaveLength(2);

    const tooMany = await client.embed("fake:embed", ["a", "b", "c"]);
    expect((tooMany as { message: string }).message).toContain("inputs=3 (at most 2)");

    expect(await client.embed("fake:embed", [])).toMatchObject({ code: "invalid_request" });
    expect(await client.embed("fake:embed", "x", { stream: true } as never)).toMatchObject({ code: "invalid_request" });
    expect(await client.embed("fake:embed", "x", { dimensions: 7 })).toMatchObject({ code: "unsupported_setting" });
  });

  test("a kind no bound model produces is refused as output:<kind>", async () => {
    const { client } = setup();
    const image = await client.image("fake:chat:1", "a cat");
    expect((image as { message: string }).message).toContain("output:image");
    const audio = await client.audio("fake:chat:1", "hello", { voice: "v" });
    expect((audio as { message: string }).message).toContain("output:audio");
    const video = await client.video("fake:chat:1", "a cat", { durationSeconds: 4 });
    expect((video as { message: string }).message).toContain("output:video");
    expect(await client.image("fake:chat:1", "a cat", { size: { width: 1, height: 1 }, aspectRatio: "1:1" })).toMatchObject({
      code: "invalid_request",
    });
  });

  test("a binding that cannot be built is binding_unavailable", async () => {
    const client = new AiClient(
      new InMemoryCatalogue({ providers: [provider], providerModels: [textModel] }),
      () => {
        throw new Error("no AWS profile");
      },
    );
    const result = await client.text("fake:chat:1", "hi");
    expect(result).toMatchObject({ kind: "request", code: "binding_unavailable" });
    expect((result as { message: string }).message).toContain("no AWS profile");
  });

  test("a binding is built once per provider and shared across calls", async () => {
    let built = 0;
    const binding = new FakeBinding();
    const client = new AiClient(new InMemoryCatalogue({ providers: [provider], providerModels: [textModel] }), () => {
      built += 1;
      return binding;
    });
    await client.text("fake:chat:1", "a");
    await client.text("fake:chat:1", "b");
    expect(built).toBe(1);
  });

  test("a binding that returns an error value passes it through, and a thrown one becomes binding_raised", async () => {
    const failing: IAiBinding = {
      shape: BINDING_SHAPE_CHAT,
      generate: async () => aiCallError({ kind: "throttle", code: "slow_down", message: "slow", retryable: true }),
      stream: async function* () {
        throw new Error("boom");
      },
    };
    const client = new AiClient(new InMemoryCatalogue({ providers: [provider], providerModels: [textModel] }), () => failing);
    expect(await client.text("fake:chat:1", "hi")).toMatchObject({ code: "slow_down", retryable: true });
    const originalError = console.error;
    console.error = () => undefined;
    try {
      expect(await client.text("fake:chat:1", "hi", { stream: true })).toMatchObject({ code: "binding_raised" });
    } finally {
      console.error = originalError;
    }
  });

  test("a model that fails on replayed reasoning is sent the history without it", async () => {
    const noReplay = AiProviderModelSchema.parse({
      providerId: "fake",
      id: "kimi",
      settings: modelSettingsOf(textInTextOut({ contextTokens: 1000, outputTokens: 100, reasoningReplay: false })),
    });
    const binding = new FakeBinding();
    const client = new AiClient(new InMemoryCatalogue({ providers: [provider], providerModels: [noReplay] }), () => binding);
    const thinking = AiMessageSchema.parse({
      role: AiRole.ASSISTANT,
      content: [
        { kind: "reasoning", text: "hmm", signature: "s" },
        { kind: "text", text: "earlier" },
      ],
    });
    await client.text("fake:kimi", [aiMessageFromText(AiRole.USER, "q"), thinking, aiMessageFromText(AiRole.USER, "q2")]);
    expect(binding.requests[0]!.messages[1]).toEqual({ role: "assistant", content: "earlier" });
  });

  test("an unsent role never reaches the binding", async () => {
    const { binding, client } = setup();
    const note = aiMessageFromText(AiRole.register("note"), "recorded");
    await client.text("fake:chat:1", [aiMessageFromText(AiRole.USER, "q"), note]);
    expect(binding.requests[0]!.messages).toHaveLength(1);
  });

  test("cancel stops a call before it reaches the binding", async () => {
    const { binding, client } = setup();
    const call = client.text("fake:chat:1", "hi");
    call.cancel("changed my mind");
    expect(await call).toMatchObject({ kind: "canceled" });
    expect(binding.requests).toHaveLength(0);
  });

  test("the signal reaches the binding, and a cancel aborts it", async () => {
    let seen: AbortSignal | undefined;
    const slow: IAiBinding = {
      shape: BINDING_SHAPE_CHAT,
      generate: (_request, _route, signal) => {
        seen = signal;
        return new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(new Error("aborted")));
        });
      },
      stream: async function* () {
        yield* [];
      },
    };
    const client = new AiClient(new InMemoryCatalogue({ providers: [provider], providerModels: [textModel] }), () => slow);
    const call = client.text("fake:chat:1", "hi");
    const waiting = call.wait();
    await Bun.sleep(10);
    expect(seen?.aborted).toBe(false);
    call.cancel();
    expect(await waiting).toMatchObject({ kind: "canceled" });
    expect(seen?.aborted).toBe(true);
  });
});
