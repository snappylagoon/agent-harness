import { describe, expect, test } from "bun:test";

import type { ChatRequest, RequestContext } from "@agent-harness/core/converters/Converter";
import { Disposition, Param } from "@agent-harness/core/converters/Policy";
import { OpenAiFlavour, createOpenAiConverter, openAiErrorMap, openAiFinishReason, openAiUsage } from "@agent-harness/core/converters/openai";
import type { OpenAiModelFacts } from "@agent-harness/core/converters/openai";

import { usageFromChat } from "@agent-harness/core/converters/Usage";

import { agreementProblems, dispositionFor } from "../Support";
import { describeFixtures } from "../ollama/CaseRunner";

const ROUTER_MODEL = "anthropic/claude-sonnet-4.5";
const MODEL = { provider: "openai", id: "gpt-4.1" };
const ids = () => {
  let n = 0;
  return { next: (prefix: string) => `${prefix}_${n++}` };
};
const requestContext = (flavour: string, policy = false): RequestContext => ({ model: { provider: flavour, id: "gpt-4.1" }, policy: { requireParameters: policy }, media: new Map(), ids: ids() });
const user = { role: "user", content: "hi" } as const;
const base = (extra: Partial<ChatRequest> = {}): ChatRequest => ({ messages: [user], ...extra }) as ChatRequest;
const tool = { type: "function", function: { name: "f", parameters: { type: "object" } } } as const;

const openai = createOpenAiConverter();
const router = createOpenAiConverter({ flavour: OpenAiFlavour.OpenRouter });
describeFixtures(
  "openai",
  (name) => ({ converter: (name.startsWith("openrouter") ? router : openai) as never, modelOf: () => (name.startsWith("openrouter") ? ROUTER_MODEL : MODEL.id) }),
  { id: "chatcmpl-test", created: 1700000000 },
);

describe("the policy for an OpenAI server and for OpenRouter (field, then require_parameters off and on)", () => {
  const rows: [string, "openai" | "openrouter", ChatRequest, string, Disposition, Disposition][] = [
    ["openai passes temperature", "openai", base({ temperature: 1 }), Param.Temperature, Disposition.Pass, Disposition.Pass],
    ["openai has no top_k", "openai", base({ top_k: 3 }), Param.TopK, Disposition.Drop, Disposition.Refuse],
    ["openai has no repetition_penalty", "openai", base({ repetition_penalty: 1.2 }), Param.RepetitionPenalty, Disposition.Drop, Disposition.Refuse],
    ["openrouter passes top_k", "openrouter", base({ top_k: 3 }), Param.TopK, Disposition.Pass, Disposition.Pass],
    ["openai passes logprobs", "openai", base({ logprobs: true }), Param.Logprobs, Disposition.Pass, Disposition.Pass],
    ["openai grammar is always refused", "openai", base({ response_format: { type: "grammar", grammar: "g" } as never }), Param.ResponseFormat, Disposition.Refuse, Disposition.Refuse],
    ["openai reasoning needs Responses: refused", "openai", base({ reasoning: { effort: "high" } }), Param.Reasoning, Disposition.Refuse, Disposition.Refuse],
    ["openrouter takes reasoning", "openrouter", base({ reasoning: { effort: "high" } }), Param.Reasoning, Disposition.Pass, Disposition.Pass],
    ["openai cannot read video", "openai", base({ messages: [{ role: "user", content: [{ type: "video_url", video_url: { url: "https://x/v.mp4" } }] }] }), Param.Temperature, Disposition.Refuse, Disposition.Refuse],
  ];
  test.each(rows)("%s", (_name, flavour, request, field, relaxed, strict) => {
    const caps = (flavour === "openai" ? openai : router).capabilities(MODEL);
    expect(dispositionFor(request, caps, false, field)).toBe(relaxed);
    expect(dispositionFor(request, caps, true, field)).toBe(strict);
  });

  test.each([
    ["openai", openai, [Param.Temperature, Param.Seed, Param.TopK, Param.LogitBias, Param.TopLogprobs]],
    ["openrouter", router, [Param.TopK, Param.MinP, Param.RepetitionPenalty, Param.Temperature]],
  ] as const)("%s: what is listed is passed and what is not is dropped or refused", (flavour, converter, params) => {
    const sample: Record<string, Partial<ChatRequest>> = {
      [Param.Temperature]: { temperature: 1 },
      [Param.Seed]: { seed: 1 },
      [Param.TopK]: { top_k: 3 },
      [Param.MinP]: { min_p: 0.1 },
      [Param.RepetitionPenalty]: { repetition_penalty: 1.1 },
      [Param.LogitBias]: { logit_bias: { "1": 1 } },
      [Param.TopLogprobs]: { top_logprobs: 2 },
    };
    const probes = params.map((param) => ({ param, request: base(sample[param]) }));
    expect(agreementProblems(converter as never, MODEL, probes, requestContext(flavour))).toEqual([]);
  });
});

describe("what a model declares decides the parameters", () => {
  const facts: Record<string, OpenAiModelFacts> = {
    o: { reasoningEfforts: new Set(["low", "high"]), developerRole: true },
    old: { tools: false, vision: false },
  };
  const withFacts = createOpenAiConverter({ factsOf: (id) => facts[id] });
  const sent = (id: string, request: ChatRequest) => {
    const converted = withFacts.toProviderRequest(request, { ...requestContext("openai"), model: { provider: "openai", id } });
    return converted.ok ? converted.value.body : converted.error;
  };

  test("a reasoning model is sent its effort and keeps the developer role", () => {
    expect(sent("o", base({ messages: [{ role: "developer", content: "d" }, user], reasoning: { effort: "high" } }))).toMatchObject({
      reasoning_effort: "high",
      messages: [{ role: "developer" }, { role: "user" }],
    });
  });

  test("an effort the model lacks is refused", () => {
    expect(sent("o", base({ reasoning: { effort: "xhigh" } }))).toMatchObject({ field: "reasoning" });
  });

  test("a model without the developer role is sent system, one without tools or vision refuses them", () => {
    expect(sent("old", base({ messages: [{ role: "developer", content: "d" }, user] }))).toMatchObject({ messages: [{ role: "system" }, { role: "user" }] });
    expect(sent("old", base({ tools: [tool] }))).toMatchObject({ messages: [user] });
    expect(sent("old", base({ messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "https://x/a.png" } }] }] }))).toMatchObject({ field: "messages[0].content[0]" });
  });

  test("max_tokens goes under the name the server reads", () => {
    const older = createOpenAiConverter({ maxTokensField: "max_tokens" });
    const converted = older.toProviderRequest(base({ max_completion_tokens: 9 }), requestContext("openai"));
    expect(converted.ok && converted.value.body).toMatchObject({ max_tokens: 9 });
  });

  test("a server tool is refused: an OpenAI server calls function tools only", () => {
    const converted = openai.toProviderRequest(base({ tools: [{ type: "openrouter:web_search" } as never] }), requestContext("openai"));
    expect(converted).toMatchObject({ ok: false, error: { field: "tools" } });
  });
});

describe("streaming asks for usage, and the usage is the last chunk", () => {
  test("OpenRouter's trailing usage frame repeats its terminal choice without ending the message twice", () => {
    const translator = router.fromProviderStream({ model: MODEL, id: "r", created: 1, ids: ids() });
    const terminal = { index: 0, delta: { role: "assistant", content: "" }, finish_reason: "tool_calls" };
    expect(translator.push({ choices: [terminal] })).toHaveLength(1);
    expect(translator.push({ choices: [terminal], usage: { prompt_tokens: 1, completion_tokens: 2 } })).toEqual([]);
    expect(translator.end()).toMatchObject([{ choices: [], usage: { prompt_tokens: 1, completion_tokens: 2 } }]);
  });
  test.each([["openai"], ["openrouter"]] as const)("%s", (flavour) => {
    const converted = (flavour === "openai" ? openai : router).toProviderRequest(base({ stream: true }), requestContext(flavour));
    expect(converted.ok && converted.value.body).toMatchObject({ stream: true, stream_options: { include_usage: true } });
  });

  test("a stream with no finish reason ends in an error chunk, after any usage", () => {
    const translator = openai.fromProviderStream({ id: "s", created: 1, model: MODEL, ids: ids() });
    translator.push({ choices: [{ index: 0, delta: { content: "a" } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
    const tail = translator.end();
    expect(tail.map((chunk) => (chunk.error === undefined ? "usage" : "error"))).toEqual(["error", "usage"]);
  });

  test("an error event is an error chunk", () => {
    const translator = openai.fromProviderStream({ id: "s", created: 1, model: MODEL, ids: ids() });
    const chunks = translator.push({ error: { message: "overloaded", code: 503 } });
    expect(chunks[0]?.error).toMatchObject({ code: 503, message: "overloaded" });
    expect(translator.end()).toEqual([]);
  });
});

describe("usage and finish reasons", () => {
  const rows: [string, unknown, number | undefined, number | undefined, number | undefined][] = [
    ["cached and reasoning tokens", { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 60 }, completion_tokens_details: { reasoning_tokens: 12 } }, 120, 60, 12],
    ["plain counts", { prompt_tokens: 5, completion_tokens: 1 }, 6, undefined, undefined],
    ["no counts is no usage", {}, undefined, undefined, undefined],
  ];
  test.each(rows)("%s", (_name, raw, total, cached, reasoning) => {
    const usage = openAiUsage(raw);
    expect([usage?.total_tokens, usage?.prompt_tokens_details?.cached_tokens, usage?.completion_tokens_details?.reasoning_tokens]).toEqual([total, cached, reasoning]);
  });

  test.each([
    ["numeric cache writes", 1, 7, 1],
    ["explicit zero cache writes", 0, 8, 0],
    ["absent cache writes", undefined, 8, 0],
    ["non-numeric cache writes", "1", 8, 0],
  ] as const)("%s preserve uncached input", (_name, written, input, cacheWrite) => {
    const usage = openAiUsage({ prompt_tokens: 10, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 2, cache_write_tokens: written } });
    expect(usageFromChat(usage!)).toMatchObject({ inputTokens: input, outputTokens: 3, cacheReadTokens: 2, cacheWriteTokens: cacheWrite });
  });

  test.each([
    ["stop", "stop"],
    ["length", "length"],
    ["tool_calls", "tool_calls"],
    ["content_filter", "content_filter"],
    ["function_call", "tool_calls"],
    [null, "stop"],
    ["something_new", "stop"],
  ])("finish %p is %p", (finish, expected) => {
    expect(openAiFinishReason(finish) as string).toBe(expected);
  });

  test("a compatible server that says stop for a tool call is read as tool_calls", () => {
    const converted = openai.fromProviderResponse(
      { choices: [{ finish_reason: "stop", message: { role: "assistant", content: null, tool_calls: [{ id: "c", type: "function", function: { name: "f", arguments: "{}" } }] } }] },
      { id: "r", created: 1, model: MODEL, ids: ids() },
    );
    expect(converted.ok && converted.value.choices[0]?.finish_reason).toBe("tool_calls");
  });

  test("an answer with no choice is an error", () => {
    expect(openai.fromProviderResponse({ choices: [] }, { id: "r", created: 1, model: MODEL, ids: ids() }).ok).toBe(false);
  });
});

describe("errors", () => {
  test("an OpenRouter body keeps its kind and status", () => {
    expect(openAiErrorMap({ status: 402, body: { error: { code: 402, message: "m", metadata: { error_type: "payment_required", provider_code: "p" } } } })).toMatchObject({
      status: 402,
      retryable: false,
      body: { error: { metadata: { error_type: "payment_required", provider_code: "p" } } },
    });
  });

  test("a body that is not JSON keeps its text", () => {
    expect(openAiErrorMap({ status: 502, body: "bad gateway" })).toMatchObject({ retryable: true, body: { error: { message: "bad gateway" } } });
  });
});
