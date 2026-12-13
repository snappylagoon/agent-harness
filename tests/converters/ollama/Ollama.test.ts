import { describe, expect, test } from "bun:test";

import type { ChatRequest, RequestContext } from "@agent-harness/core/converters/Converter";
import { Disposition, Param } from "@agent-harness/core/converters/Policy";
import { createOllamaConverter, fromOllamaEmbedResponse, ollamaFinishReason, ollamaUsage, toOllamaEmbedRequest } from "@agent-harness/core/converters/ollama";
import type { OllamaModelFacts } from "@agent-harness/core/converters/ollama";

import { agreementProblems, dispositionFor } from "../Support";
import { describeFixtures } from "./CaseRunner";

const MODEL = { provider: "ollama", id: "m" };
const ids = () => {
  let n = 0;
  return { next: (prefix: string) => `${prefix}_${n++}` };
};
const requestContext = (policy = false): RequestContext => ({ model: MODEL, policy: { requireParameters: policy }, media: new Map(), ids: ids() });
const response = { id: "r", created: 1, model: MODEL, ids: ids() };
const user = { role: "user", content: "hi" } as const;
const base = (extra: Partial<ChatRequest> = {}): ChatRequest => ({ messages: [user], ...extra }) as ChatRequest;
const tool = { type: "function", function: { name: "f", parameters: { type: "object" } } } as const;

const converter = createOllamaConverter({ contextTokens: 4096 });
describeFixtures("ollama", () => ({ converter: converter as never, modelOf: () => "qwen3:8b" }), { id: "chatcmpl-test", created: 1700000000 });

// what a model declares in /api/show decides what is passed
const FACTS: Record<string, OllamaModelFacts> = {
  plain: { tools: false, vision: false, thinking: "none" },
  thinker: { tools: true, vision: true, thinking: "boolean" },
  leveled: { tools: true, vision: false, thinking: ["low", "medium", "high"] },
};
const withFacts = createOllamaConverter({ factsOf: (id) => FACTS[id] });
const sentBody = (id: string, request: ChatRequest) => {
  const converted = withFacts.toProviderRequest(request, { ...requestContext(), model: { provider: "ollama", id } });
  return converted.ok ? converted.value.body : converted.error;
};

describe("the policy for what Ollama can do (field, then require_parameters off and on)", () => {
  const caps = converter.capabilities(MODEL);
  const rows: [string, ChatRequest, string, Disposition, Disposition][] = [
    ["top_k is passed", base({ top_k: 5 }), Param.TopK, Disposition.Pass, Disposition.Pass],
    ["logit_bias has no equivalent", base({ logit_bias: { "1": 2 } }), Param.LogitBias, Disposition.Drop, Disposition.Refuse],
    ["parallel_tool_calls has no equivalent", base({ tools: [tool], parallel_tool_calls: false }), Param.ParallelToolCalls, Disposition.Drop, Disposition.Refuse],
    ["tool_choice auto passes", base({ tools: [tool], tool_choice: "auto" }), Param.ToolChoice, Disposition.Pass, Disposition.Pass],
    ["a forced tool is always refused", base({ tools: [tool], tool_choice: "required" }), Param.ToolChoice, Disposition.Refuse, Disposition.Refuse],
    ["logprobs are always refused", base({ logprobs: true }), Param.Logprobs, Disposition.Refuse, Disposition.Refuse],
    ["a json schema is native", base({ response_format: { type: "json_schema", json_schema: { name: "x", strict: true, schema: {} } } }), Param.ResponseFormat, Disposition.Pass, Disposition.Pass],
    ["python is always refused", base({ response_format: { type: "python" } as never }), Param.ResponseFormat, Disposition.Refuse, Disposition.Refuse],
  ];
  test.each(rows)("%s", (_name, request, field, relaxed, strict) => {
    expect(dispositionFor(request, caps, false, field)).toBe(relaxed);
    expect(dispositionFor(request, caps, true, field)).toBe(strict);
  });

  test("what is listed is passed and what is not is dropped or refused", () => {
    const probes = [
      { param: Param.Temperature, request: base({ temperature: 1 }) },
      { param: Param.Seed, request: base({ seed: 1 }) },
      { param: Param.RepetitionPenalty, request: base({ repetition_penalty: 1.1 }) },
      { param: Param.TopA, request: base({ top_a: 0.1 }) },
      { param: Param.LogitBias, request: base({ logit_bias: { "1": 1 } }) },
    ];
    expect(agreementProblems(converter as never, MODEL, probes, requestContext())).toEqual([]);
  });
});

describe("what /api/show declares about a model", () => {
  const think = (effort: string): ChatRequest => base({ reasoning: { effort } as never });
  const rows: [string, string, ChatRequest, unknown][] = [
    ["a boolean thinker is told to think for any effort", "thinker", think("low"), true],
    ["a boolean thinker told none is told not to", "thinker", think("none"), false],
    ["a leveled model gets the level it names", "leveled", think("medium"), "medium"],
    ["a leveled model has no off switch to send", "leveled", think("none"), undefined],
    ["a model that does not think is sent no think", "plain", base(), undefined],
    ["a model that does not think is not asked to be off", "plain", think("none"), undefined],
  ];
  test.each(rows)("%s", (_name, id, request, expected) => {
    expect((sentBody(id, request) as Record<string, unknown>)["think"]).toBe(expected);
  });

  const refused: [string, string, ChatRequest, string][] = [
    ["an effort the leveled model lacks", "leveled", think("xhigh"), "reasoning"],
    ["an effort asked of a model that does not think", "plain", think("high"), "reasoning"],
    ["tools for a model with no tool support", "plain", base({ tools: [tool] }), "tools"],
    ["an image for a model without vision", "leveled", base({ messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }] }] }), "messages[0].content[0]"],
  ];
  test.each(refused)("refused: %s", (_name, id, request, field) => {
    expect(sentBody(id, request)).toMatchObject({ field });
  });
});

describe("usage arithmetic: Ollama counts what it evaluated, the cache is on top", () => {
  const rows: [string, Record<string, unknown>, number | null, number, number][] = [
    ["prompt, output and a cache hit", { prompt_eval_count: 30, eval_count: 4, prompt_eval_cached_count: 70 }, 100, 4, 70],
    ["no cache count", { prompt_eval_count: 30, eval_count: 4 }, 30, 4, 0],
    ["a full hit leaves the prompt count out", { eval_count: 4, prompt_eval_cached_count: 50 }, 50, 4, 50],
    ["no counts at all is not guessed", { done: true }, null, 0, 0],
  ];
  test.each(rows)("%s", (_name, frame, prompt, completion, cached) => {
    const usage = ollamaUsage(frame);
    expect(usage === null ? null : usage.prompt_tokens).toBe(prompt);
    if (usage !== null) {
      expect([usage.completion_tokens, usage.total_tokens, usage.prompt_tokens_details?.cached_tokens]).toEqual([completion, (prompt ?? 0) + completion, cached]);
    }
  });

  test("an embedding needs only the prompt count", () => {
    expect(ollamaUsage({ prompt_eval_count: 7 }, { embedding: true })).toMatchObject({ prompt_tokens: 7, completion_tokens: 0 });
  });
});

describe("finish reasons: a tool call is known by its presence, never by done_reason", () => {
  test.each([
    ["stop", false, "stop"],
    ["stop", true, "tool_calls"],
    ["length", false, "length"],
    ["length", true, "length"],
    [undefined, false, "stop"],
  ] as const)("done_reason %p, tools %p", (reason, called, expected) => {
    expect(ollamaFinishReason(reason, called)).toBe(expected);
  });
});

describe("the stream translator", () => {
  const run = (frames: Record<string, unknown>[], end = true) => {
    const translator = converter.fromProviderStream({ ...response, id: "s", created: 1 });
    const chunks = frames.flatMap((frame) => translator.push(frame));
    return end ? [...chunks, ...translator.end()] : chunks;
  };
  const done = { done: true, done_reason: "stop", prompt_eval_count: 1, eval_count: 2 };

  test("the role comes once, on the first chunk", () => {
    const roles = run([{ message: { content: "a" } }, { message: { content: "b" } }, done]).map((chunk) => chunk.choices[0]?.delta.role);
    expect(roles).toEqual(["assistant", undefined, undefined, undefined]);
  });

  test.each([
    ["an error frame", [{ error: "boom" }], "Ollama reported: boom"],
    ["a tool call without a name", [{ message: { tool_calls: [{ function: { arguments: {} } }] } }], "a tool call without a name or an object of arguments"],
    ["a final frame without counts", [{ done: true }], "usage is never guessed"],
    ["a stream that ends before its final frame", [{ message: { content: "a" } }], "ended before its final frame"],
  ])("%s ends in an error chunk", (_name, frames, message) => {
    const errors = run(frames as never).filter((chunk) => chunk.error !== undefined);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.error?.message).toContain(message);
  });

  test("nothing follows a finished stream", () => {
    expect(run([done], false)).toHaveLength(2);
    expect(run([done]).slice(2)).toEqual([]);
  });

  test("two tool calls in one frame get their own indexes and ids", () => {
    const frame = { message: { tool_calls: [{ function: { name: "a", arguments: {} } }, { id: "x", function: { name: "b", arguments: "{\"k\":1}" } }] } };
    const calls = run([frame, done]).flatMap((chunk) => chunk.choices[0]?.delta.tool_calls ?? []);
    expect(calls.map((call) => [call.index, call.id, call.function?.name, call.function?.arguments])).toEqual([
      [0, "call_0", "a", "{}"],
      [1, "x", "b", "{\"k\":1}"],
    ]);
  });
});

describe("/api/embed", () => {
  test("a list of texts, truncate off, the window and the dimensions", () => {
    const converted = toOllamaEmbedRequest({ model: "x", input: ["a", "b"], dimensions: 256 }, "nomic", { contextTokens: 2048 });
    expect(converted.ok && converted.value.body).toEqual({ model: "nomic", input: ["a", "b"], truncate: false, options: { num_ctx: 2048 }, dimensions: 256 });
  });

  test.each([
    ["token arrays", [1, 2, 3]],
    ["chunk lists", [["a"], ["b"]]],
    ["multimodal items", [{ content: [{ type: "text", text: "a" }] }]],
  ])("%s are refused", (_name, input) => {
    expect(toOllamaEmbedRequest({ model: "x", input } as never, "nomic")).toMatchObject({ ok: false, error: { field: "input" } });
  });

  test("input_type is dropped, or refused when parameters are required", () => {
    const loose = toOllamaEmbedRequest({ model: "x", input: "a", input_type: "query" }, "n");
    expect(loose.ok && loose.value.report.dropped).toEqual([{ field: "input_type", reason: "Ollama has no input type" }]);
    expect(toOllamaEmbedRequest({ model: "x", input: "a", input_type: "query" }, "n", { requireParameters: true }).ok).toBe(false);
  });

  const answer = { embeddings: [[0.5, -1]], prompt_eval_count: 3 };
  test("the answer is a list of embeddings with the prompt count", () => {
    const converted = fromOllamaEmbedResponse(answer, response, { expected: 1 });
    expect(converted.ok && converted.value).toEqual({ object: "list", model: "m", data: [{ object: "embedding", index: 0, embedding: [0.5, -1] }], usage: { prompt_tokens: 3, total_tokens: 3 } });
  });

  test("base64 encodes the floats as little-endian float32", () => {
    const converted = fromOllamaEmbedResponse(answer, response, { expected: 1, encoding: "base64" });
    const text = converted.ok ? (converted.value.data[0]?.embedding as string) : "";
    expect([...new Float32Array(Uint8Array.from(Buffer.from(text, "base64")).buffer)]).toEqual([0.5, -1]);
  });

  test.each([
    ["a count that does not match", answer, 2, "embedding_count"],
    ["an answer with no prompt count", { embeddings: [[1]] }, 1, "missing_usage"],
  ])("%s", (_name, body, expected, code) => {
    expect(fromOllamaEmbedResponse(body, response, { expected })).toMatchObject({ ok: false, error: { body: { error: { metadata: { provider_code: code } } } } });
  });
});
