import { describe, expect, test } from "bun:test";

import type { DecisionsRequest, DecisionsResult, ExtractionsRequest, ExtractionsResult, RerankRequest, RerankResult } from "@agent-harness/openrouter";

import { AiClient } from "@agent-harness/core/Client";
import { BINDING_SHAPE_CHAT } from "@agent-harness/core/Execution";
import type { ChatRoute, IAiBinding } from "@agent-harness/core/Execution";
import type { AiCallError } from "@agent-harness/core/Errors";
import { aiCallError, isAiCallError } from "@agent-harness/core/generation/Result";
import { AiCallErrorKind } from "@agent-harness/core/Errors";
import { InMemoryCatalogue, AiProviderSchema } from "@agent-harness/core/models/Catalogue";
import { AiLabModelSchema, AiLabSchema, AiProviderModelSchema } from "@agent-harness/core/models/Cards";
import { AiOutputModality, textInMediaOut, textInTextOut } from "@agent-harness/core/models/Capabilities";
import { modelSettingsOf } from "@agent-harness/core/models/Catalogue";
import { noulQuestion, decisionsRequest } from "@agent-harness/core/decisions/index";

const decisions = textInMediaOut({ modality: AiOutputModality.Decisions, contextTokens: 8000 });
const reranker = textInMediaOut({ modality: AiOutputModality.Rerank, contextTokens: 8000 });
const chatOnly = textInTextOut({ contextTokens: 8000, outputTokens: 1000 });

const lab = (id: string, capabilities: typeof decisions) =>
  AiLabModelSchema.parse({ id, labId: "lab", name: id, settings: modelSettingsOf(capabilities) });
const offered = (providerId: string, id: string) => AiProviderModelSchema.parse({ providerId, id, labModelId: id });

const catalogue = new InMemoryCatalogue({
  labs: [AiLabSchema.parse({ id: "lab", name: "Lab" })],
  labModels: [lab("judge", decisions), lab("ranker", reranker), lab("talker", chatOnly)],
  providers: [AiProviderSchema.parse({ id: "p1", protocol: "p" }), AiProviderSchema.parse({ id: "p2", protocol: "p" })],
  providerModels: [offered("p1", "judge"), offered("p2", "judge"), offered("p1", "ranker"), offered("p1", "talker")],
});

const answerOf = (model: string): DecisionsResult => ({
  model,
  usage: { input_tokens: 1, output_tokens: 1 },
  answers: { q: { type: "noul", noul: 0.9 } },
});

const failing = (retryable: boolean): AiCallError =>
  aiCallError({ kind: AiCallErrorKind.Transport, code: "boom", message: "down", retryable });

/** A binding that records the requests it gets and answers per provider: its own result, or an error it is told to give. */
class FakeDecider implements IAiBinding {
  readonly shape = BINDING_SHAPE_CHAT;
  readonly sent: { provider: string; model: string }[] = [];
  constructor(private readonly errors: Readonly<Record<string, AiCallError>> = {}) {}

  // eslint-disable-next-line require-yield
  async *stream(): AsyncGenerator<never> {
    throw new Error("no chat here");
  }

  async decide(request: DecisionsRequest, route: ChatRoute): Promise<DecisionsResult | AiCallError> {
    this.sent.push({ provider: route.provider.id, model: request.model });
    return this.errors[route.provider.id] ?? answerOf(request.model);
  }

  async rerank(request: RerankRequest, route: ChatRoute): Promise<RerankResult | AiCallError> {
    this.sent.push({ provider: route.provider.id, model: request.model });
    return { model: request.model, results: [{ index: 0, relevance_score: 0.4, document: { text: "a" } }] };
  }

  async extract(request: ExtractionsRequest, route: ChatRoute): Promise<ExtractionsResult | AiCallError> {
    this.sent.push({ provider: route.provider.id, model: request.model });
    return { model: request.model, usage: { input_tokens: 1, output_tokens: 1 }, answers: { f: { type: "text", value: "x" } } };
  }
}

const clientOf = (binding: IAiBinding) => new AiClient(catalogue, () => binding);
const request = (model: string): DecisionsRequest => decisionsRequest({ model, state: "s", questions: { q: noulQuestion("yes?") } });

describe("AiClient.decide", () => {
  test("an address is one link: the binding is sent the wire id", async () => {
    const binding = new FakeDecider();
    const result = await clientOf(binding).decide(request("p1:judge"));
    expect(isAiCallError(result)).toBe(false);
    expect(binding.sent).toEqual([{ provider: "p1", model: "judge" }]);
  });

  test("a card routes through its offerings in order", async () => {
    const binding = new FakeDecider();
    await clientOf(binding).decide(request("judge"));
    expect(binding.sent.map((entry) => entry.provider)).toEqual(["p1"]);
  });

  test.each([
    ["a retryable failure falls to the next offering", failing(true), ["p1", "p2"], false],
    ["a final failure is the answer", failing(false), ["p1"], true],
  ])("%s", async (_name, error, providers, isError) => {
    const binding = new FakeDecider({ p1: error });
    const result = await clientOf(binding).decide(request("judge"));
    expect(binding.sent.map((entry) => entry.provider)).toEqual(providers);
    expect(isAiCallError(result)).toBe(isError);
  });

  test("a model that produces no decisions and no text is refused as unsupported_kind, before any binding call", async () => {
    const binding = new FakeDecider();
    expect(await clientOf(binding).decide(request("p1:ranker"))).toMatchObject({ kind: "request", code: "unsupported_kind" });
    expect(binding.sent).toEqual([]);
  });

  test("a box question is refused as a request error", async () => {
    const binding = new FakeDecider();
    const box = { ...request("p1:judge"), questions: { q: { type: "box", instructions: "where" } } } as DecisionsRequest;
    expect(await clientOf(binding).decide(box)).toMatchObject({ kind: "request" });
    expect(binding.sent).toEqual([]);
  });

  test("a binding with no decide serves no decisions", async () => {
    const bare: IAiBinding = { shape: BINDING_SHAPE_CHAT, async *stream() {} };
    expect(await clientOf(bare).decide(request("p1:judge"))).toMatchObject({ kind: "request", code: "unsupported_kind" });
  });

  test("an unknown address is the catalogue's refusal", async () => {
    expect(await clientOf(new FakeDecider()).decide(request("p1:ghost"))).toMatchObject({ code: "unknown_model" });
  });
});

describe("AiClient.rerank and AiClient.extract", () => {
  test("rerank needs the rerank modality", async () => {
    const binding = new FakeDecider();
    const client = clientOf(binding);
    const ok = await client.rerank({ model: "p1:ranker", query: "q", documents: ["a"] });
    expect(isAiCallError(ok)).toBe(false);
    expect(await client.rerank({ model: "p1:judge", query: "q", documents: ["a"] })).toMatchObject({ code: "unsupported_kind" });
  });

  test("extract is served by a model that produces decisions", async () => {
    const binding = new FakeDecider();
    const client = clientOf(binding);
    const ok = await client.extract({ model: "p1:judge", state: "s", fields: { f: { type: "text" } } });
    expect(isAiCallError(ok)).toBe(false);
    expect(await client.extract({ model: "p1:ranker", state: "s", fields: { f: { type: "text" } } })).toMatchObject({ code: "unsupported_kind" });
  });
});
