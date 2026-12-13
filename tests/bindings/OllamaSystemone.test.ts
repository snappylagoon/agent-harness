import { describe, expect, test } from "bun:test";

import { ManualClock } from "@agent-harness/core/Clock";
import { OllamaBinding } from "@agent-harness/core/bindings/ollama/Binding";
import { isUnknownEndpoint, systemoneBody } from "@agent-harness/core/converters/ollama";
import { ConverterProtocol } from "@agent-harness/core/converters/Registry";
import { choiceQuestion, decisionsRequest, noulQuestion, readAnswer, scoreQuestion } from "@agent-harness/core/decisions/index";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { isAiCallError } from "@agent-harness/core/generation/Result";

import { fakeFetch, providerOf, routeOf } from "./Support";
import type { Answer } from "./Support";

const provider = providerOf(ConverterProtocol.Ollama);
const route = routeOf(provider, "systemone-1");
const usage = { input_tokens: 10, output_tokens: 2 };

const questions = {
  done: noulQuestion("is it done?"),
  team: choiceQuestion("which team?", ["a", "b"]),
  urgency: scoreQuestion("how urgent?", 1, 3),
};
const request = decisionsRequest({ model: "systemone-1", state: "the ticket", questions });

function binding(answer: Answer, options: { baseUrl?: string; apiKey?: string } = {}) {
  const fake = fakeFetch(answer);
  return { fake, ollama: new OllamaBinding({ fetch: fake.fetch, attempts: 1, clock: new ManualClock(), ...options }) };
}

describe("Ollama /v1/systemone", () => {
  test("the request is the model, the state and the questions, posted to /v1/systemone", async () => {
    const { fake, ollama } = binding({ json: { model: "systemone-1", answers: { done: { type: "noul", noul: 0.9 } }, usage } });
    await ollama.decide({ ...request, user: "someone", session_id: "s" }, route);
    expect(fake.sent[0]?.url).toBe("http://localhost:11434/v1/systemone");
    expect(fake.sent[0]?.method).toBe("POST");
    expect(JSON.parse(fake.sent[0]?.body ?? "")).toEqual(JSON.parse(JSON.stringify(systemoneBody(request))));
    expect(JSON.parse(fake.sent[0]?.body ?? "")).toEqual({ model: "systemone-1", state: "the ticket", questions: request.questions });
    expect(fake.sent[0]?.headers["authorization"]).toBeUndefined();
  });

  test.each([
    ["noul", "done", { type: "noul", noul: 0.9 }, { kind: "noul", value: true, confidence: 0.9 }],
    ["choice", "team", { type: "choice", choice: "b", probabilities: { a: 0.2, b: 0.8 } }, { kind: "choice", label: "b", confidence: 0.8 }],
    ["score", "urgency", { type: "score", score: 2, confidence: 0.7 }, { kind: "score", value: 2, confidence: 0.7 }],
  ])("a %s answer is read against its question", async (_kind, id, wireAnswer, expected) => {
    const { ollama } = binding({ json: { model: "systemone-1", answers: { [id]: wireAnswer }, usage } });
    const result = await ollama.decide(request, route);
    if (isAiCallError(result)) {
      throw new Error(result.message);
    }
    expect(readAnswer(questions[id as keyof typeof questions], result.answers[id])).toMatchObject({ status: "ok", answer: expected });
  });

  test("cloud: the base URL and the bearer credential are the only differences", async () => {
    const { fake, ollama } = binding({ json: { model: "m", answers: {}, usage } }, { baseUrl: "https://ollama.com/", apiKey: "secret-token" });
    await ollama.decide(request, route);
    expect(fake.sent[0]?.url).toBe("https://ollama.com/v1/systemone");
    expect(fake.sent[0]?.headers["authorization"]).toBe("Bearer secret-token");
  });

  test.each([
    ["a plain 404", { status: 404, text: "404 page not found" }],
    ["a 404 JSON without a model", { status: 404, text: JSON.stringify({ error: "unknown endpoint" }) }],
    ["a 501", { status: 501, text: "" }],
  ])("%s is unsupported, so the cascade escalates", async (_name, answer) => {
    const { ollama } = binding(answer);
    const result = await ollama.decide(request, route);
    expect(isAiCallError(result) && result.code).toBe(AiErrorCode.UnsupportedKind);
    expect(isAiCallError(result) && result.retryable).toBe(false);
  });

  test("a 404 that names a model is a model that is not pulled", async () => {
    const { ollama } = binding({ status: 404, text: JSON.stringify({ error: "model systemone-1 not found" }) });
    const result = await ollama.decide(request, route);
    expect(isAiCallError(result) && result.code).toBe(AiErrorCode.ModelNotPulled);
  });

  test.each([
    ["not JSON", { text: "hello" }],
    ["not the schema", { json: { answers: "no" } }],
  ])("a body that is %s is an error, never an answer", async (_name, answer) => {
    const { ollama } = binding(answer);
    const result = await ollama.decide(request, route);
    expect(isAiCallError(result) && result.code).toBe(AiErrorCode.MalformedResponse);
  });

  test("a server error is retryable", async () => {
    const { ollama } = binding({ status: 503, text: JSON.stringify({ error: "busy" }) });
    const result = await ollama.decide(request, route);
    expect(isAiCallError(result) && result.retryable).toBe(true);
  });
});

describe("Ollama systemone codec", () => {
  test.each([
    [404, "404 page not found", true],
    [404, JSON.stringify({ error: "unknown endpoint" }), true],
    [404, JSON.stringify({ error: "model x not found" }), false],
    [405, "", true],
    [500, "boom", false],
  ])("isUnknownEndpoint(%d, %s) is %s", (status, text, expected) => {
    expect(isUnknownEndpoint(status, text)).toBe(expected);
  });
});
