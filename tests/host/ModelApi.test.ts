import { describe, expect, test } from "bun:test";

import { AiCallerSchema, AiErrorCode, AiTurnSchema } from "@agent-harness/core";
import type { AiCallError, AiTurn } from "@agent-harness/core";
import type { AiCall } from "@agent-harness/core/generation/Call";
import { API_PURPOSE } from "@agent-harness/core/operations/Run";
import { ModelApi, ModelApiError, GENERATION_ID_PREFIX, InMemoryModelApiRecords } from "@agent-harness/host/ModelApi";
import type { IModelApiClient, ModelApiContext } from "@agent-harness/host/ModelApi";
import { RateLimiter } from "@agent-harness/host/ModelApiLimits";
import type { ModelOffering } from "@agent-harness/host/methods/Models";
import type { ChatRequest } from "@agent-harness/openrouter";
import { zChatResult, zChatStreamChunk, zCreateEmbeddingsResponse, zGenerationContentResponse, zGenerationResponse, zListEndpointsResponse2, zMessagesResult, zModelsListResponse, zResponsesResult } from "@agent-harness/openrouter";
import { Scope, SCOPE_TABLE } from "@agent-harness/protocol/Scopes";

// The model API seam over a fake client: the record each call leaves, the generation reads, and the token's scope and limits.

const caller = AiCallerSchema.parse({ id: "svc", kind: "service" });
const ctx = (extra: Partial<ModelApiContext> = {}): ModelApiContext => ({ caller, tenant: "acme", tokenId: "tok1", scopes: [Scope.ModelsCall], ...extra });

function turn(text: string, extra: { stopReason?: AiTurn["stopReason"]; cost?: number } = {}): AiTurn {
  return AiTurnSchema.parse({
    message: { role: "assistant", content: [{ kind: "text", text }] },
    stopReason: extra.stopReason ?? "end_turn",
    usage: { inputTokens: 8, outputTokens: 4, cacheReadTokens: 2, reasoningTokens: 1, ...(extra.cost === undefined ? {} : { cost: extra.cost }) },
  });
}

/** An awaitable, iterable call over a fixed value and deltas, as `AiClient.generate` returns. */
function call(value: AiTurn | AiCallError, deltas: readonly unknown[] = []): AiCall {
  return {
    then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => Promise.resolve(value).then(resolve, reject),
    async *[Symbol.asyncIterator]() {
      for (const delta of deltas) {
        yield delta;
      }
      yield value;
    },
    cancel: () => true,
  } as unknown as AiCall;
}

const failure = { kind: "request", code: "invalid_request", message: "bad", retryable: false, partial: null, status: 400 } as AiCallError;

function fake(overrides: Partial<IModelApiClient> = {}): IModelApiClient & { seen: unknown[] } {
  const seen: unknown[] = [];
  return {
    seen,
    generate: (request) => {
      seen.push(request);
      return call(turn("hello", { cost: 0.002 }));
    },
    embed: () => call(AiTurnSchema.parse({ message: { role: "assistant", content: [{ kind: "embedding", vector: [0.1, 0.2] }] }, stopReason: "end_turn", usage: { inputTokens: 3, outputTokens: 0 } })),
    decide: async () => ({ answers: {}, model: "m", usage: { input_tokens: 5, output_tokens: 2, cost: 0.001 } }),
    rerank: async () => ({ model: "m", results: [{ index: 0, relevance_score: 0.9, document: { text: "a" } }], usage: { total_tokens: 7 } }),
    extract: async () => ({ answers: {}, model: "m", usage: { input_tokens: 4, output_tokens: 1, cost: 0.002 } }),
    imageWire: async () => failure,
    imageJobCreate: async () => failure,
    imageJobGet: async () => failure,
    videoCreate: async () => failure,
    videoGet: async () => failure,
    videoContent: async () => failure,
    speechWire: async () => failure,
    transcribeWire: async () => failure,
    ...overrides,
  };
}

const capabilities = {
  input: { modalities: new Set(["text"]), maxTokens: 1000, parameters: new Set(["temperature", "max_tokens"]) },
  output: { modalities: new Set(["text"]), maxTokens: 500 },
};
const offering = (provider: string, id: string, card: string): ModelOffering =>
  ({
    address: `${provider}:${id}`,
    key: null,
    providerId: provider,
    modelId: id,
    name: id,
    lab: null,
    labModel: { id: card, name: id, description: "a model", expiresOn: null, knowledgeCutoff: null, tokenizer: null, instructType: null, isModerated: false },
    capabilities,
    pricing: { prompt: "0.000001", completion: "0.000002" },
    discount: null,
    enabled: true,
    deprecated: false,
  }) as unknown as ModelOffering;

function api(client = fake(), options: { now?: () => Date; limiter?: RateLimiter; records?: InMemoryModelApiRecords } = {}): ModelApi {
  return new ModelApi({
    client,
    offerings: async () => [offering("bedrock", "claude-a", "anthropic/claude-a"), offering("openai", "gpt-a", "openai/gpt-a")],
    ...options,
  });
}

async function refusal(work: () => Promise<unknown>): Promise<ModelApiError> {
  try {
    await work();
  } catch (error) {
    if (error instanceof ModelApiError) {
      return error;
    }
    throw error;
  }
  throw new Error("expected a refusal");
}

const chatRequest: ChatRequest = { model: "bedrock:claude-a", messages: [{ role: "user", content: "hi" }] };

describe("the models:call scope", () => {
  test("the scope is in the scope table", () => {
    expect(Scope.ModelsCall).toBe("models:call");
    expect(SCOPE_TABLE.some((row) => row.scope === Scope.ModelsCall)).toBe(true);
  });

  test.each([
    ["models:call", [Scope.ModelsCall], true],
    ["*", [Scope.Any], true],
    ["another scope", ["sessions:read", "turns:run"], false],
    ["no scope", [], false],
  ])("a token with %s", async (_name, scopes, allowed) => {
    const work = async () => await api().chat(chatRequest, ctx({ scopes }));
    if (allowed) {
      await work();
    } else {
      expect((await refusal(work)).code).toBe(AiErrorCode.ForbiddenScope);
    }
  });
});

describe("a chat call", () => {
  test("answers in the OpenRouter shape and leaves a record the generation reads back", async () => {
    const seam = api();
    const result = (await seam.chat(chatRequest, ctx())) as { id: string };
    expect(zChatResult.safeParse(result).success).toBe(true);
    expect(result.id.startsWith(GENERATION_ID_PREFIX)).toBe(true);

    const generation = await seam.generation(result.id, ctx());
    const parsed = zGenerationResponse.safeParse(generation);
    expect(parsed.success).toBe(true);
    expect(generation).toMatchObject({
      data: { id: result.id, model: "bedrock:claude-a", provider_name: "bedrock", origin: API_PURPOSE, finish_reason: "stop", tokens_prompt: 10, tokens_completion: 4, native_tokens_cached: 2, native_tokens_reasoning: 1, total_cost: 0.002, streamed: false },
    });

    const content = await seam.generationContent(result.id, ctx());
    expect(zGenerationContentResponse.safeParse(content).success).toBe(true);
    expect(content).toMatchObject({ data: { error: null, input: { messages: [{ role: "user", content: "hi" }] }, output: { completion: "hello" } } });
  });

  test("a failed call is recorded and raised with the provider's status", async () => {
    const seam = api(fake({ generate: () => call(failure) }));
    const error = await refusal(async () => await seam.chat(chatRequest, ctx()));
    expect([error.status, error.errorType]).toEqual([400, "invalid_request"]);
  });

  test("a stream is chunks in the spec's shape, ending with the finish reason and the usage", async () => {
    const deltas = [{ kind: "text", index: 0, text: "he" }, { kind: "text", index: 0, text: "llo" }, { kind: "message_stop", stopReason: "end_turn" }];
    const seam = api(fake({ generate: () => call(turn("hello"), deltas) }));
    const stream = (await seam.chat({ ...chatRequest, stream: true }, ctx())) as AsyncIterable<unknown>;
    const chunks: { choices: { delta: { content?: string }; finish_reason: string | null }[]; usage?: unknown; id: string }[] = [];
    for await (const chunk of stream) {
      chunks.push(chunk as (typeof chunks)[number]);
    }
    expect(chunks.every((chunk) => zChatStreamChunk.safeParse(chunk).success)).toBe(true);
    expect(chunks.map((chunk) => chunk.choices[0]?.delta.content ?? "").join("")).toBe("hello");
    expect(chunks.at(-2)?.choices[0]?.finish_reason).toBe("stop");
    expect(chunks.at(-1)?.usage).toMatchObject({ prompt_tokens: 10, completion_tokens: 4 });
    expect(await seam.generation(chunks[0]!.id, ctx())).toMatchObject({ data: { streamed: true } });
  });
});

describe("the generation reads", () => {
  test("an unknown id is a typed 404", async () => {
    const error = await refusal(async () => await api().generation("gen-nope", ctx()));
    expect([error.code, error.status]).toEqual([AiErrorCode.GenerationNotFound, 404]);
  });

  test("another token's generation is as good as not there; another tenant's too", async () => {
    const seam = api();
    const { id } = (await seam.chat(chatRequest, ctx())) as { id: string };
    expect((await refusal(async () => await seam.generation(id, ctx({ tokenId: "tok2" })))).code).toBe(AiErrorCode.GenerationNotFound);
    expect((await refusal(async () => await seam.generationContent(id, ctx({ tenant: "other" })))).code).toBe(AiErrorCode.GenerationNotFound);
  });
});

describe("the token's limits", () => {
  const limits = (extra: Record<string, unknown>) => ({ requestsPerMinute: null, maxOutputTokens: null, allowedModels: null, dailyUsd: null, ...extra }) as ModelApiContext["limits"];

  test("a token with no limits is unlimited", async () => {
    const seam = api(fake(), { limiter: new RateLimiter(() => 0) });
    for (let i = 0; i < 5; i += 1) {
      await seam.chat({ ...chatRequest, max_tokens: 99_999 }, ctx({ limits: null }));
    }
  });

  test("a model outside allowedModels is refused before any call", async () => {
    const client = fake();
    const seam = api(client);
    const error = await refusal(async () => await seam.chat({ ...chatRequest, model: "openai/gpt-a" }, ctx({ limits: limits({ allowedModels: ["bedrock:*"] }) })));
    expect([error.code, error.status]).toEqual([AiErrorCode.ModelNotAllowed, 403]);
    expect(client.seen).toHaveLength(0);
  });

  test("more output tokens than maxOutputTokens is a 400", async () => {
    const seam = api();
    const error = await refusal(async () => await seam.chat({ ...chatRequest, max_tokens: 600 }, ctx({ limits: limits({ maxOutputTokens: 512 }) })));
    expect([error.code, error.status]).toEqual([AiErrorCode.OutputLimitExceeded, 400]);
    await seam.chat({ ...chatRequest, max_tokens: 512 }, ctx({ limits: limits({ maxOutputTokens: 512 }) }));
  });

  test("over requestsPerMinute is a 429 with the seconds to wait", async () => {
    let now = 0;
    const seam = api(fake(), { limiter: new RateLimiter(() => now) });
    const withLimit = ctx({ limits: limits({ requestsPerMinute: 2 }) });
    await seam.chat(chatRequest, withLimit);
    await seam.chat(chatRequest, withLimit);
    const error = await refusal(async () => await seam.chat(chatRequest, withLimit));
    expect([error.code, error.status, error.retryAfterSeconds]).toEqual([AiErrorCode.RateLimited, 429, 30]);
    now += 30_000;
    await seam.chat(chatRequest, withLimit);
  });

  test("the daily USD cap is read from the token's own records of the day", async () => {
    const seam = api(fake(), { records: new InMemoryModelApiRecords() });
    const capped = ctx({ limits: limits({ dailyUsd: 0.003 }) });
    await seam.chat(chatRequest, capped);
    await seam.chat(chatRequest, capped);
    const error = await refusal(async () => await seam.chat(chatRequest, capped));
    expect([error.code, error.status]).toEqual([AiErrorCode.DailySpendReached, 402]);
    await seam.chat(chatRequest, ctx({ tokenId: "tok2", limits: limits({ dailyUsd: 0.003 }) }));
  });
});

describe("responses and messages", () => {
  test("a text responses call is converted over chat and answered in the responses shape", async () => {
    const client = fake();
    const { result, dropped } = await api(client).responses({ model: "bedrock:claude-a", input: "hi", instructions: "be brief", max_output_tokens: 50, store: false }, ctx());
    expect(zResponsesResult.safeParse(result).success).toBe(true);
    expect(result.output_text).toBe("hello");
    expect(dropped).toEqual([{ field: "store", reason: expect.any(String) }]);
    expect(client.seen[0]).toMatchObject({ messages: [{ role: "system", content: "be brief" }, { role: "user", content: "hi" }], max_completion_tokens: 50 });
  });

  test("a text messages call is converted over chat and answered in the messages shape", async () => {
    const { result } = await api().messages({ model: "bedrock:claude-a", max_tokens: 50, system: "be brief", messages: [{ role: "user", content: "hi" }] }, ctx());
    expect(zMessagesResult.safeParse(result).success).toBe(true);
    expect(result.content).toMatchObject([{ type: "text", text: "hello" }]);
  });

  test.each([
    ["responses: tools", async (seam: ModelApi) => await seam.responses({ model: "m", input: "hi", tools: [{ type: "function", name: "f", parameters: {} }] } as never, ctx())],
    ["responses: stream", async (seam: ModelApi) => await seam.responses({ model: "m", input: "hi", stream: true }, ctx())],
    ["messages: tools", async (seam: ModelApi) => await seam.messages({ model: "m", max_tokens: 5, messages: [{ role: "user", content: "x" }], tools: [{ name: "f", input_schema: {} }] } as never, ctx())],
  ])("%s is a 400 invalid_request, never silently dropped", async (_name, run) => {
    const client = fake();
    const error = await refusal(async () => await run(api(client)));
    expect([error.code, error.status]).toEqual([AiErrorCode.InvalidRequest, 400]);
    expect(client.seen).toHaveLength(0);
  });
});

describe("embeddings, rerank and decisions", () => {
  test("embeddings answer in the spec's shape and are recorded", async () => {
    const seam = api();
    const body = (await seam.embeddings({ model: "bedrock:embed", input: ["a"] }, ctx())) as { id: string };
    expect(zCreateEmbeddingsResponse.safeParse(body).success).toBe(true);
    expect(await seam.generation(body.id, ctx())).toMatchObject({ data: { api_type: "embeddings", tokens_prompt: 3 } });
  });

  test("rerank and decisions go through the client, are recorded and keep their own id", async () => {
    const seam = api();
    const ranked = await seam.rerank({ model: "m", query: "q", documents: ["a"] }, ctx());
    const decided = await seam.decide({ model: "m", questions: {} } as never, ctx());
    expect(await seam.generation(ranked.id!, ctx())).toMatchObject({ data: { api_type: "rerank" } });
    expect(await seam.generation(decided.id!, ctx())).toMatchObject({ data: { api_type: "decisions", tokens_prompt: 5, tokens_completion: 2 } });
  });

  test("a rerank refusal of the client is raised typed", async () => {
    const error = await refusal(async () => await api(fake({ rerank: async () => failure })).rerank({ model: "m", query: "q", documents: ["a"] }, ctx()));
    expect(error.status).toBe(400);
  });
});

describe("extractions", () => {
  const extractRequest = { model: "m", state: "s", questions: {} } as never;

  test("an extraction is recorded with its own id and usage", async () => {
    const seam = api();
    const result = await seam.extract(extractRequest, ctx());
    expect(result.id).toStartWith(GENERATION_ID_PREFIX);
    expect(await seam.generation(result.id!, ctx())).toMatchObject({ data: { api_type: "extractions", tokens_prompt: 4, tokens_completion: 1 } });
  });

  test("an extraction refusal of the client is raised typed", async () => {
    const error = await refusal(async () => await api(fake({ extract: async () => failure })).extract(extractRequest, ctx()));
    expect(error.status).toBe(400);
  });
});

describe("the output_modalities filter", () => {
  const modelOf = (id: string, modalities: string[]): ModelOffering => ({ ...offering("p", id, `lab/${id}`), capabilities: { ...capabilities, output: { modalities: new Set(modalities), maxTokens: 1 } } }) as unknown as ModelOffering;
  const seam = new ModelApi({
    client: fake(),
    offerings: async () => [modelOf("chat", ["text"]), modelOf("emb", ["embeddings"]), modelOf("rr", ["rerank"]), modelOf("dec", ["decisions"]), modelOf("img", ["image", "text"])],
  });
  const idsOf = async (value: string) => ((await seam.listModels({ output_modalities: value }, ctx())) as { data: { id: string }[] }).data.map((model) => model.id);

  test.each([
    ["decisions", ["lab/dec"]],
    ["rerank", ["lab/rr"]],
    ["embeddings", ["lab/emb"]],
    ["image", ["lab/img"]],
    ["rerank,decisions", ["lab/dec", "lab/rr"]],
  ])("%s", async (value, expected) => {
    expect([...(await idsOf(value))].sort()).toEqual(expected);
  });

  test("listModelsOfKind is the same list as the filter", async () => {
    const list = (await seam.listModelsOfKind("embeddings", {}, ctx())) as { data: { id: string }[] };
    expect(list.data.map((model) => model.id)).toEqual(["lab/emb"]);
  });
});

describe("models", () => {
  test("the list and the endpoints of a card are in the spec's shape", async () => {
    const seam = api();
    const list = await seam.listModels({}, ctx());
    expect(zModelsListResponse.safeParse(list).success).toBe(true);
    expect((list as { total_count: number }).total_count).toBe(2);
    const endpoints = await seam.modelEndpoints("anthropic", "claude-a", ctx());
    expect(zListEndpointsResponse2.safeParse(endpoints).success).toBe(true);
    expect((await refusal(async () => await seam.modelEndpoints("anthropic", "nope", ctx()))).status).toBe(404);
  });

  test("the token only sees the models it may call", async () => {
    const list = (await api().listModels({}, ctx({ limits: { requestsPerMinute: null, maxOutputTokens: null, dailyUsd: null, allowedModels: ["openai/*"] } }))) as { data: { id: string }[] };
    expect(list.data.map((model) => model.id)).toEqual(["openai/gpt-a"]);
  });
});
