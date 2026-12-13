import { describe, expect, test } from "bun:test";

import { AiClient } from "@agent-harness/core/Client";
import type { ChatRequest, ChatResult } from "@agent-harness/core/converters/Converter";
import {
  chooseDecisionMode,
  decideWithChat,
  decisionEligibility,
  decisionsRequest,
  noulQuestion,
  readAnswer,
} from "@agent-harness/core/decisions/index";
import type { DecisionsOutcome } from "@agent-harness/core/decisions/index";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { BINDING_SHAPE_CHAT } from "@agent-harness/core/Execution";
import type { IAiBinding } from "@agent-harness/core/Execution";
import { isAiCallError } from "@agent-harness/core/generation/Result";
import { AiLabModelSchema, AiLabSchema, AiProviderModelSchema } from "@agent-harness/core/models/Cards";
import { AiOutputModality, textInEmbeddingOut, textInMediaOut, textInTextOut } from "@agent-harness/core/models/Capabilities";
import { AiProviderSchema, InMemoryCatalogue, modelSettingsOf } from "@agent-harness/core/models/Catalogue";

const decisionsCard = textInMediaOut({ modality: AiOutputModality.Decisions, contextTokens: 8000 });
const structuredCard = textInTextOut({ contextTokens: 8000, outputTokens: 1000, structured: true });
const plainCard = textInTextOut({ contextTokens: 8000, outputTokens: 1000 });
const embedder = textInEmbeddingOut({ inputTokens: 512, dimensions: [8] });
const imager = textInMediaOut({ modality: AiOutputModality.Image, contextTokens: 8000 });

const question = noulQuestion("is it done?");
const request = decisionsRequest({ model: "p:plain", state: "s", questions: { q: question } });
const good = '{"q": {"answer": true, "probability": 0.9}}';

function chatResult(content: string): ChatResult {
  return {
    id: "c",
    object: "chat.completion",
    created: 0,
    model: "m",
    system_fingerprint: null,
    choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content } }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  } as ChatResult;
}

/** A chat binding that records every chat request and replies with the given texts in order. */
function chatBinding(replies: string[]): { binding: IAiBinding; seen: ChatRequest[] } {
  const seen: ChatRequest[] = [];
  const binding: IAiBinding = {
    shape: BINDING_SHAPE_CHAT,
    async *stream() {},
    async generate(chat) {
      seen.push(chat);
      return chatResult(replies[seen.length - 1] ?? replies[replies.length - 1] ?? "");
    },
  };
  return { binding, seen };
}

const lab = (id: string, capabilities: typeof plainCard) =>
  AiLabModelSchema.parse({ id, labId: "lab", name: id, settings: modelSettingsOf(capabilities) });
const catalogue = new InMemoryCatalogue({
  labs: [AiLabSchema.parse({ id: "lab", name: "Lab" })],
  labModels: [lab("plain", plainCard), lab("structured", structuredCard)],
  providers: [AiProviderSchema.parse({ id: "p", protocol: "p" })],
  providerModels: ["plain", "structured"].map((id) => AiProviderModelSchema.parse({ providerId: "p", id, labModelId: id })),
});

describe("the decision mode", () => {
  test.each([
    ["p:structured", undefined, true, "structured"],
    ["p:plain", undefined, false, "plain"],
    ["p:plain", "structured", true, "structured"],
    ["p:structured", "plain", false, "plain"],
  ] as const)("%s with jsonMode %s sends response_format: %s (%s)", async (model, jsonMode, sendsFormat, mode) => {
    const { binding, seen } = chatBinding([good]);
    const options = jsonMode === undefined ? undefined : { jsonMode };
    const result = await new AiClient(catalogue, () => binding).decide({ ...request, model }, undefined, options);
    expect("response_format" in (seen[0] as object)).toBe(sendsFormat);
    expect((result as DecisionsOutcome).how).toEqual({ mode, parse: "json" });
    if (!sendsFormat) {
      expect(seen[0]?.messages[0]?.content as string).toContain('"q"');
      expect(seen[0]?.temperature).toBe(0);
    }
  });

  test.each([
    [structuredCard, undefined, "structured"],
    [plainCard, undefined, "plain"],
    [plainCard, "auto", "plain"],
    [plainCard, "structured", "structured"],
  ] as const)("chooseDecisionMode(%#) is %s", (card, override, expected) => {
    expect(chooseDecisionMode(card, override)).toBe(expected);
  });
});

describe("the plain retry", () => {
  const chatOver = (replies: string[], mode: "plain" | "structured" = "plain") => {
    const { binding, seen } = chatBinding(replies);
    return { seen, run: () => decideWithChat((chat) => binding.generate!(chat, {} as never), request, mode) };
  };

  test("a bad reply then a valid one: one retry quoting the error, parse retry", async () => {
    const { seen, run } = chatOver(["I think yes", good]);
    const result = (await run()) as DecisionsOutcome;
    expect(seen).toHaveLength(2);
    expect(seen[1]?.messages.map((message) => message.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(result.how).toEqual({ mode: "plain", parse: "retry" });
  });

  test("two bad replies are an invalid_output error", async () => {
    const { seen, run } = chatOver(["nope", "still nope"]);
    const result = await run();
    expect(seen).toHaveLength(2);
    expect(isAiCallError(result) && result.code).toBe(AiErrorCode.InvalidOutput);
  });

  test("the structured mode does not retry", async () => {
    const { seen, run } = chatOver(["nope", good], "structured");
    expect(isAiCallError(await run())).toBe(true);
    expect(seen).toHaveLength(1);
  });

  test("a missing confidence stays invalid", async () => {
    const result = (await chatOver(['{"q": {"answer": true}}']).run()) as DecisionsOutcome;
    expect(readAnswer(question, result.answers["q"]).status).toBe("invalid");
  });
});

describe("decisionEligibility", () => {
  test.each([
    ["decisions", decisionsCard, "native"],
    ["text with structured output", structuredCard, "structured"],
    ["text only", plainCard, "plain"],
    ["embeddings", embedder, "none"],
    ["image", imager, "none"],
  ] as const)("%s is %s", (_name, card, kind) => {
    const eligibility = decisionEligibility(card);
    expect(eligibility.kind).toBe(kind);
    expect(eligibility.reason.length > 0).toBe(true);
  });
});

describe("a binding that only streams (Bedrock)", () => {
  /** A binding with no `generate`: the reply arrives as chunks, a reasoning chunk first, the usage last. */
  function streamOnly(parts: string[]): { binding: IAiBinding; seen: ChatRequest[] } {
    const seen: ChatRequest[] = [];
    const binding: IAiBinding = {
      shape: BINDING_SHAPE_CHAT,
      async *stream(chat) {
        seen.push(chat);
        const chunk = (delta: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
          ({ chunk: { id: "s", object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta, finish_reason: null }], ...extra } }) as never;
        yield chunk({ reasoning: "thinking about it" });
        for (const part of parts) {
          yield chunk({ content: part });
        }
        yield { chunk: { id: "s", object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 } } } as never;
      },
    };
    return { binding, seen };
  }

  test.each([
    ["plain JSON in pieces", ['{"q": {"answer": ', 'true, "probability": 0.9}}'], "json"],
    ["a fence in pieces", ["```js", 'on\n{"q": {"answer": true, "probability": 0.9}}\n', "```"], "fence"],
  ] as const)("%s is answered from the folded stream", async (_name, parts, parse) => {
    const { binding, seen } = streamOnly([...parts]);
    const result = await new AiClient(catalogue, () => binding).decide({ ...request, model: "p:plain" });
    expect(isAiCallError(result)).toBe(false);
    expect((result as DecisionsOutcome).how).toEqual({ mode: "plain", parse });
    expect((result as DecisionsOutcome).usage).toMatchObject({ input_tokens: 3, output_tokens: 4 });
    expect("response_format" in (seen[0] as object)).toBe(false);
  });
});
