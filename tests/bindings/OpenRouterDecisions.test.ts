import { describe, expect, test } from "bun:test";

import { ManualClock } from "@agent-harness/core/Clock";
import { OpenRouterBinding } from "@agent-harness/core/bindings/openrouter/Binding";
import { ConverterProtocol } from "@agent-harness/core/converters/Registry";
import {
  decisionsRequest,
  extractionsRequest,
  noulQuestion,
  readAnswer,
  readExtractions,
  readRerank,
  rerankRequest,
} from "@agent-harness/core/decisions/index";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { isAiCallError } from "@agent-harness/core/generation/Result";

import { fakeFetch, providerOf, routeOf } from "./Support";
import type { Answer } from "./Support";

const provider = providerOf(ConverterProtocol.OpenRouter);
const route = routeOf(provider, "m");
const usage = { input_tokens: 1, output_tokens: 1 };

function binding(answer: Answer) {
  const fake = fakeFetch(answer);
  const router = new OpenRouterBinding({ baseUrl: "https://openrouter.ai/api/v1", apiKey: "k", fetch: fake.fetch, attempts: 1, clock: new ManualClock() });
  return { fake, router };
}

const question = noulQuestion("yes?");
const decisions = decisionsRequest({ model: "typesafe/jev-1.13", state: "text", questions: { q: question } });
const documents = [
  { id: "a", text: "one" },
  { id: "b", text: "two" },
];
const rerank = rerankRequest({ model: "cohere/rerank-v3.5", query: "q", documents });
const fields = [{ name: "amount", type: "number" }] as const;
const extractions = extractionsRequest({ model: "m", state: "I paid 5 euros", fields });

describe("OpenRouter decide, rerank and extract", () => {
  test("decide posts to /systemone with the bearer key and reads the answer", async () => {
    const { fake, router } = binding({ json: { model: "typesafe/jev-1.13", answers: { q: { type: "noul", noul: 0.96 } }, usage } });
    const result = await router.decide(decisions, route);
    expect(fake.sent[0]?.url).toBe("https://openrouter.ai/api/v1/systemone");
    expect(fake.sent[0]?.headers["authorization"]).toBe("Bearer k");
    expect(JSON.parse(fake.sent[0]?.body ?? "")).toEqual(JSON.parse(JSON.stringify(decisions)));
    if (isAiCallError(result)) {
      throw new Error(result.message);
    }
    expect(readAnswer(question, result.answers["q"])).toMatchObject({ status: "ok", answer: { value: true, confidence: 0.96 } });
  });

  test("rerank posts to /rerank and the scores read back by document", async () => {
    const { fake, router } = binding({
      json: {
        model: "cohere/rerank-v3.5",
        results: [
          { index: 1, relevance_score: 0.9, document: { text: "two" } },
          { index: 0, relevance_score: 0.1, document: { text: "one" } },
        ],
      },
    });
    const result = await router.rerank(rerank, route);
    expect(fake.sent[0]?.url).toBe("https://openrouter.ai/api/v1/rerank");
    if (isAiCallError(result)) {
      throw new Error(result.message);
    }
    expect(readRerank(documents, result)).toMatchObject({ status: "ok", ranked: [{ id: "b", score: 0.9 }, { id: "a", score: 0.1 }] });
  });

  test("extract posts to the alpha path beside /v1 and reads the field", async () => {
    const { fake, router } = binding({ json: { model: "m", answers: { amount: { type: "number", value: 5 } }, usage } });
    const result = await router.extract(extractions, route);
    expect(fake.sent[0]?.url).toBe("https://openrouter.ai/api/alpha/extractions");
    if (isAiCallError(result)) {
      throw new Error(result.message);
    }
    expect(readExtractions(fields, result)["amount"]).toMatchObject({ status: "ok" });
  });

  test.each([
    ["decide", (router: OpenRouterBinding) => router.decide(decisions, route)],
    ["rerank", (router: OpenRouterBinding) => router.rerank(rerank, route)],
    ["extract", (router: OpenRouterBinding) => router.extract(extractions, route)],
  ])("%s: a drifted body is an error value, never a default answer", async (_name, call) => {
    const { router } = binding({ json: { drifted: true } });
    const result = await call(router);
    expect(isAiCallError(result) && result.code).toBe(AiErrorCode.MalformedResponse);
  });

  test("decide: a body that is not JSON is an error value", async () => {
    const { router } = binding({ text: "<html>" });
    const result = await router.decide(decisions, route);
    expect(isAiCallError(result) && result.code).toBe(AiErrorCode.MalformedResponse);
  });

  test("decide: an HTTP failure keeps its status", async () => {
    const { router } = binding({ status: 401, json: { error: { message: "no", code: 401 } } });
    const result = await router.decide(decisions, route);
    expect(isAiCallError(result) && result.status).toBe(401);
  });
});
