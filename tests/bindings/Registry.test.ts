import { describe, expect, test } from "bun:test";

import { AnthropicAuth, AnthropicBinding, parseAnthropicModels } from "@agent-harness/core/bindings/anthropic/Binding";
import type { DiscoveredAnthropicModel, DiscoveredModelCache } from "@agent-harness/core/bindings/anthropic/Binding";
import { envSecretResolver } from "@agent-harness/core/bindings/Credentials";
import { GoogleBinding } from "@agent-harness/core/bindings/google/Binding";
import { OpenAiBinding } from "@agent-harness/core/bindings/openai/Binding";
import { OpenRouterBinding } from "@agent-harness/core/bindings/openrouter/Binding";
import { listedModel } from "@agent-harness/core/bindings/http/Deps";
import { PROTOCOLS, bindingFor } from "@agent-harness/core/bindings/index";
import { ManualClock } from "@agent-harness/core/Clock";
import { ConverterProtocol } from "@agent-harness/core/converters/Registry";
import { isAiCallError } from "@agent-harness/core/generation/Result";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";

import { AnthropicConnectionSchema } from "@agent-harness/plugin-providers/Connection";

import { REQUEST, collect, fakeFetch, providerOf, routeOf, sse } from "./Support";

const CHAT = { id: "c", object: "chat.completion", created: 1, model: "m", choices: [{ index: 0, message: { role: "assistant", content: "Hi" }, finish_reason: "stop" }] };

describe("the registry", () => {
  test.each([
    [ConverterProtocol.OpenAi, OpenAiBinding],
    [ConverterProtocol.OpenRouter, OpenRouterBinding],
    [ConverterProtocol.AnthropicMessages, AnthropicBinding],
    [ConverterProtocol.GeminiGenerateContent, GoogleBinding],
  ])("protocol %p builds its binding from the provider row", (protocol, binding) => {
    expect(Object.keys(PROTOCOLS)).toContain(protocol);
    expect(bindingFor(providerOf(protocol, { credentialRef: "secret:env:X" }))).toBeInstanceOf(binding);
  });
});

describe("the credential of a provider row", () => {
  test("is the row's reference, resolved at the call through the host's resolver", async () => {
    const asked: string[] = [];
    const { fetch, sent } = fakeFetch({ json: CHAT });
    const provider = providerOf(ConverterProtocol.OpenAi, { credentialRef: "secret:db:openai", connection: { base_url: "https://llm.test/v1" } });
    const binding = OpenAiBinding.fromProvider(provider, { fetch, clock: new ManualClock(), resolveSecret: async (ref) => (asked.push(ref), "sk-from-store") });
    await binding.generate(REQUEST, routeOf(provider, "m"));
    expect(asked).toEqual(["secret:db:openai"]);
    expect(sent[0]?.headers["authorization"]).toBe("Bearer sk-from-store");
  });

  test("that names nothing is a request error with the store's code, and no request", async () => {
    const { fetch, sent } = fakeFetch({ json: CHAT });
    const provider = providerOf(ConverterProtocol.OpenAi, { credentialRef: "secret:env:AH_NOT_SET_FOR_TEST" });
    const binding = OpenAiBinding.fromProvider(provider, { fetch, clock: new ManualClock() });
    const result = await binding.generate(REQUEST, routeOf(provider, "m"));
    expect(isAiCallError(result) && [result.code, result.retryable]).toEqual([AiErrorCode.SecretNotFound, false]);
    expect(sent).toHaveLength(0);
  });

  test("without a secrets store only secret:env: resolves", async () => {
    await expect(envSecretResolver("secret:file:/x")).rejects.toThrow("names nothing");
  });
});

describe("the OpenRouter row", () => {
  test("sends its attribution headers and passes the routing fields through", async () => {
    const { fetch, sent } = fakeFetch({ json: CHAT });
    const provider = providerOf(ConverterProtocol.OpenRouter, { credentialRef: "secret:env:K", connection: { referer: "https://app.test", title: "Harness", base_url: "https://or.test/api/v1" } });
    const binding = OpenRouterBinding.fromProvider(provider, { fetch, clock: new ManualClock(), resolveSecret: async () => "sk-or" });
    await binding.generate({ ...REQUEST, provider: { order: ["anthropic"], allow_fallbacks: false } } as typeof REQUEST, routeOf(provider, "vendor/model"));
    expect(sent[0]?.url).toBe("https://or.test/api/v1/chat/completions");
    expect(sent[0]?.headers["http-referer"]).toBe("https://app.test");
    expect(sent[0]?.headers["x-title"]).toBe("Harness");
    expect(JSON.parse(sent[0]?.body ?? "{}")).toMatchObject({ model: "vendor/model", provider: { order: ["anthropic"], allow_fallbacks: false } });
  });
});

describe("discovery of the models a provider lists", () => {
  const discovered = (protocol: string) => providerOf(protocol, { credentialRef: "secret:env:K" });
  const deps = (fetch: ReturnType<typeof fakeFetch>["fetch"]) => ({ fetch, clock: new ManualClock(), resolveSecret: async () => "sk-test" });

  test.each([
    ["OpenRouter", ConverterProtocol.OpenRouter, { data: [{ id: "vendor/exact-v1", context_length: 131072, top_provider: { max_completion_tokens: 32768 } }] }, [131072, undefined, 32768], ["model", undefined, "top_route"]],
    ["Google", ConverterProtocol.GeminiGenerateContent, { models: [{ name: "models/vendor-exact-v1", inputTokenLimit: 1048576, outputTokenLimit: 65536, supportedGenerationMethods: ["generateContent"] }] }, [undefined, 1048576, 65536], [undefined, "model", "model"]],
  ] as const)("%s refresh retains exact identity, documented source fields, retrieval time and scope", async (_label, protocol, json, expected, scopes) => {
    const { fetch, sent } = fakeFetch({ json });
    const provider = discovered(protocol);
    const binding = protocol === ConverterProtocol.OpenRouter ? OpenRouterBinding.fromProvider(provider, deps(fetch)) : GoogleBinding.fromProvider(provider, deps(fetch));
    const [model] = await binding.refreshMetadata(provider, new AbortController().signal);
    const quantities = [model?.limits.contextTokens, model?.limits.maxPromptTokens, model?.limits.maxOutputTokens];
    expect(quantities.map(limit => limit?.value)).toEqual([...expected]);
    expect(quantities.map(limit => limit?.source.scope)).toEqual([...scopes]);
    expect(model?.providerId).toBe(provider.id);
    expect(model?.limits.maxOutputTokens?.source).toMatchObject({ providerId: provider.id, modelId: model?.modelId, retrievedAt: new ManualClock().now().toISOString(), field: protocol === ConverterProtocol.OpenRouter ? "top_provider.max_completion_tokens" : "outputTokenLimit" });
    expect(model?.limits.maxOutputTokens?.source.url).toBe(sent[0]!.url.split("?")[0]);
  });

  test("OpenAI: the ids", async () => {
    const { fetch, sent } = fakeFetch({ json: { data: [{ id: "gpt-a" }, { id: "gpt-b" }, { nope: 1 }] } });
    const models = await OpenAiBinding.fromProvider(discovered(ConverterProtocol.OpenAi), deps(fetch)).discover(discovered(ConverterProtocol.OpenAi));
    expect(models.map((model) => model.id)).toEqual(["gpt-a", "gpt-b"]);
    expect(models.map((model) => [model.settings.input.maxTokens, model.settings.output.maxTokens, model.maxPromptTokens])).toEqual([
      [undefined, undefined, undefined], [undefined, undefined, undefined],
    ]);
    expect(sent[0]?.url).toBe("https://api.openai.com/v1/models");
  });

  test("OpenRouter: the model window and top provider output ceiling survive independently", async () => {
    const { fetch } = fakeFetch({ json: { data: [{ id: "v/m", name: "V: M", context_length: 131072, top_provider: { max_completion_tokens: 32768 } }] } });
    const provider = discovered(ConverterProtocol.OpenRouter);
    const [model] = await OpenRouterBinding.fromProvider(provider, deps(fetch)).discover(provider);
    expect([model?.id, model?.providerName, model?.settings.input.maxTokens, model?.settings.output.maxTokens, model?.maxPromptTokens]).toEqual(["v/m", "V: M", 131072, 32768, undefined]);
  });

  test("Anthropic: every page", async () => {
    const { fetch, sent } = fakeFetch(
      { json: { data: [{ id: "claude-a", display_name: "A" }], has_more: true, last_id: "claude-a" } },
      { json: { data: [{ id: "claude-b", display_name: "B", max_input_tokens: 200000 }], has_more: false } },
    );
    const provider = discovered(ConverterProtocol.AnthropicMessages);
    const models = await AnthropicBinding.fromProvider(provider, deps(fetch)).discover(provider);
    expect(models.map((model) => model.id)).toEqual(["claude-a", "claude-b"]);
    expect(sent[1]?.url).toContain("after_id=claude-a");
    expect(sent[0]?.headers["x-api-key"]).toBe("sk-test");
  });

  test("Google: the models that generate content, by their bare id", async () => {
    const { fetch } = fakeFetch({
      json: {
        models: [
          { name: "models/gemini-a", displayName: "A", inputTokenLimit: 1048576, outputTokenLimit: 65536, supportedGenerationMethods: ["generateContent"] },
          { name: "models/embed-a", supportedGenerationMethods: ["embedContent"] },
        ],
      },
    });
    const provider = discovered(ConverterProtocol.GeminiGenerateContent);
    const models = await GoogleBinding.fromProvider(provider, deps(fetch)).discover(provider);
    expect(models.map((model) => model.id)).toEqual(["gemini-a"]);
    expect([models[0]?.maxPromptTokens, models[0]?.settings.output.maxTokens, models[0]?.settings.input.maxTokens]).toEqual([1048576, 65536, undefined]);
  });

  test.each([undefined, 0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])("invalid or absent advertised limits (%p) stay unknown", (limit) => {
    const model = listedModel(discovered(ConverterProtocol.OpenRouter), "v/m", undefined, limit, limit, limit);
    expect([model.settings.input.maxTokens, model.settings.output.maxTokens, model.maxPromptTokens]).toEqual([undefined, undefined, undefined]);
  });

  test("a failing list is an error, not an empty catalogue", async () => {
    const { fetch } = fakeFetch({ status: 401, json: {} });
    const provider = discovered(ConverterProtocol.OpenAi);
    await expect(OpenAiBinding.fromProvider(provider, deps(fetch)).discover(provider)).rejects.toThrow("401");
  });
});

describe("the Anthropic auth scheme", () => {
  const answer = { id: "msg_1", type: "message", role: "assistant", model: "m", content: [{ type: "text", text: "Hi" }], stop_reason: "end_turn", usage: { input_tokens: 3, output_tokens: 1 } };
  const streamText = sse(
    { event: "message_start", data: { type: "message_start", message: { id: "msg_1", model: "m", usage: { input_tokens: 3, output_tokens: 0 } } } },
    { event: "content_block_start", data: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } },
    { event: "content_block_delta", data: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hi" } } },
    { event: "content_block_stop", data: { type: "content_block_stop", index: 0 } },
    { event: "message_delta", data: { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } } },
    { event: "message_stop", data: { type: "message_stop" } },
  );

  test.each([
    ["default (omitted)", undefined, "x-api-key", "sk-test", "authorization"],
    ["x-api-key", AnthropicAuth.XApiKey, "x-api-key", "sk-test", "authorization"],
    ["bearer", AnthropicAuth.Bearer, "authorization", "Bearer sk-test", "x-api-key"],
  ] as const)("%s sends %s and omits %s on generate, stream and discover", async (_label, auth, expectedHeader, expectedValue, absentHeader) => {
    const connection: Record<string, unknown> = { base_url: "https://gw.test", ...(auth === undefined ? {} : { auth }) };
    expect(AnthropicConnectionSchema.safeParse(connection).success).toBe(true);
    const provider = providerOf(ConverterProtocol.AnthropicMessages, { credentialRef: "secret:gateway:outsystems", connection });

    const gen = fakeFetch({ json: answer });
    const bindingGen = AnthropicBinding.fromProvider(provider, { fetch: gen.fetch, clock: new ManualClock(), resolveSecret: async () => "sk-test" });
    await bindingGen.generate(REQUEST, routeOf(provider, "Claude (Auto-Router)"));
    expect(gen.sent[0]?.headers[expectedHeader]).toBe(expectedValue);
    expect(gen.sent[0]?.headers[absentHeader]).toBeUndefined();

    const strm = fakeFetch({ text: streamText });
    const bindingStrm = AnthropicBinding.fromProvider(provider, { fetch: strm.fetch, clock: new ManualClock(), resolveSecret: async () => "sk-test" });
    await collect(bindingStrm.stream(REQUEST, routeOf(provider, "Claude (Auto-Router)")));
    expect(strm.sent[0]?.headers[expectedHeader]).toBe(expectedValue);
    expect(strm.sent[0]?.headers[absentHeader]).toBeUndefined();

    const disc = fakeFetch({ json: { data: [{ id: "Claude (Auto-Router)" }], has_more: false } });
    const bindingDisc = AnthropicBinding.fromProvider(provider, { fetch: disc.fetch, clock: new ManualClock(), resolveSecret: async () => "sk-test" });
    const models = await bindingDisc.discover(provider);
    expect(models.map((m) => m.id)).toEqual(["Claude (Auto-Router)"]);
    expect(disc.sent[0]?.headers[expectedHeader]).toBe(expectedValue);
    expect(disc.sent[0]?.headers[absentHeader]).toBeUndefined();
  });

  test("rejects an unknown auth value in the connection schema", () => {
    expect(AnthropicConnectionSchema.safeParse({ auth: "basic" }).success).toBe(false);
  });

  test("parseAnthropicModels handles { data } and bare arrays, reading max_tokens and max_output_tokens", () => {
    const wrapped = parseAnthropicModels({
      data: [
        { id: "claude-sonnet-4-6", display_name: "Claude Sonnet 4.6", max_input_tokens: 1_000_000, max_tokens: 64_000 },
        { id: "deepseek-v3.2", max_input_tokens: 128_000, max_output_tokens: 8_000 },
        { id: "claude-sonnet-4-6", display_name: "Duplicate" },
        { id: "", max_input_tokens: 10 },
      ],
    });
    expect(wrapped).toEqual([
      { id: "claude-sonnet-4-6", displayName: "Claude Sonnet 4.6", maxInputTokens: 1_000_000, maxOutputTokens: 64_000 },
      { id: "deepseek-v3.2", maxInputTokens: 128_000, maxOutputTokens: 8_000 },
    ]);

    const bare = parseAnthropicModels([{ id: "gpt-5.4", max_input_tokens: 200_000, max_output_tokens: 32_000 }]);
    expect(bare).toEqual([{ id: "gpt-5.4", maxInputTokens: 200_000, maxOutputTokens: 32_000 }]);
  });

  test("AnthropicBinding.discover populates output limits, enriches Claude reasoning, and caches for offline fallback", async () => {
    const provider = providerOf(ConverterProtocol.AnthropicMessages, {
      credentialRef: "secret:gateway:outsystems",
      connection: { base_url: "https://gw.test", auth: AnthropicAuth.Bearer },
    });
    const stored = new Map<string, readonly DiscoveredAnthropicModel[]>();
    const modelsCache: DiscoveredModelCache = {
      read: (id) => stored.get(id) ?? [],
      write: (id, rows) => {
        stored.set(id, rows);
      },
    };

    const live = fakeFetch({
      json: {
        data: [
          { id: "claude-sonnet-4-6", display_name: "Claude Sonnet 4.6", max_input_tokens: 1_000_000, max_tokens: 64_000 },
          { id: "deepseek-v3.2", max_input_tokens: 128_000, max_output_tokens: 8_000 },
          { id: "Claude (Auto-Router)", max_input_tokens: null, max_tokens: null },
        ],
        has_more: false,
      },
    });
    const binding = AnthropicBinding.fromProvider(provider, { fetch: live.fetch, clock: new ManualClock(), resolveSecret: async () => "sk-test", modelsCache });
    const discovered = await binding.discover(provider);

    const sonnet = discovered.find((m) => m.id === "claude-sonnet-4-6")!;
    expect(sonnet.providerName).toBe("Claude Sonnet 4.6");
    expect(sonnet.settings.input?.maxTokens).toBe(1_000_000);
    expect(sonnet.settings.output?.maxTokens).toBe(64_000);
    expect(sonnet.settings.input?.reasoning?.supportedEfforts?.has("high")).toBe(true);

    const deepseek = discovered.find((m) => m.id === "deepseek-v3.2")!;
    expect(deepseek.settings.input?.maxTokens).toBe(128_000);
    expect(deepseek.settings.output?.maxTokens).toBe(8_000);
    expect(deepseek.settings.input?.reasoning).toBeUndefined();

    expect(stored.get(provider.id)?.map((m) => m.id)).toEqual(["claude-sonnet-4-6", "deepseek-v3.2", "Claude (Auto-Router)"]);

    // Live failure falls back to cached models instead of throwing.
    const failing = fakeFetch({ status: 503, json: { error: "down" } });
    const offlineBinding = AnthropicBinding.fromProvider(provider, { fetch: failing.fetch, clock: new ManualClock(), resolveSecret: async () => "sk-test", modelsCache });
    const fallback = await offlineBinding.discover(provider);
    expect(fallback.map((m) => m.id)).toEqual(["claude-sonnet-4-6", "deepseek-v3.2", "Claude (Auto-Router)"]);
  });

  test("a probed capability carries over from the cache and only a supported reasoning verdict offers reasoning", async () => {
    const provider = providerOf(ConverterProtocol.AnthropicMessages, {
      credentialRef: "secret:gateway:outsystems",
      connection: { base_url: "https://gw.test", auth: AnthropicAuth.Bearer },
    });
    const probed = (reasoning: "supported" | "ignored" | "rejected" | "unknown") => ({ reasoning, tools: "supported", image: "supported" }) as const;
    const stored = new Map<string, readonly DiscoveredAnthropicModel[]>([
      [provider.id, [
        { id: "claude-custom-0043", capabilities: probed("supported") },
        { id: "claude-custom-0002", capabilities: probed("ignored") },
        { id: "claude-custom-0005", capabilities: probed("rejected") },
      ]],
    ]);
    const modelsCache: DiscoveredModelCache = { read: (id) => stored.get(id) ?? [], write: (id, rows) => void stored.set(id, rows) };
    const live = fakeFetch({ json: { data: [{ id: "claude-custom-0043" }, { id: "claude-custom-0002" }, { id: "claude-custom-0005" }, { id: "claude-custom-0099" }], has_more: false } });
    const binding = AnthropicBinding.fromProvider(provider, { fetch: live.fetch, clock: new ManualClock(), resolveSecret: async () => "sk-test", modelsCache });
    const found = await binding.discover(provider);
    const efforts = (id: string) => found.find((m) => m.id === id)!.settings.input?.reasoning?.supportedEfforts;
    expect([...(efforts("claude-custom-0043") ?? [])]).toEqual(["off", "low", "medium", "high"]);
    expect(efforts("claude-custom-0002")).toBeUndefined();
    expect(efforts("claude-custom-0005")).toBeUndefined();
    expect(efforts("claude-custom-0099")).toBeUndefined();
    expect(stored.get(provider.id)?.find((m) => m.id === "claude-custom-0043")?.capabilities?.reasoning).toBe("supported");
  });
});
