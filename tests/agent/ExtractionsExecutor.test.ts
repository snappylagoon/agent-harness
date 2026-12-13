import { describe, expect, test } from "bun:test";

import type { ExtractionsRequest, ExtractionsResult } from "@agent-harness/openrouter";

import type { AiCallError } from "@agent-harness/core/Errors";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { isAiCallError } from "@agent-harness/core/generation/index";
import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import { ENDPOINT_KINDS, OPERATIONS } from "@agent-harness/core/operations/Names";
import type { OperationId } from "@agent-harness/core/operations/Names";
import { AiFactsSchema, AiTitleSchema } from "@agent-harness/core/operations/Results";
import { decisionExecutors } from "@agent-harness/agent/operations/Decision";
import { extractionExecutor, extractionExecutors } from "@agent-harness/agent/operations/Extractions";
import type { ExecutorAnswer, ExecutorCall } from "@agent-harness/agent/operations/Executor";

const { Extraction } = ENDPOINT_KINDS;
const TITLE = OPERATIONS["title.generate"].id;
const EXTRACT = OPERATIONS["memory.extract"].id;

type Answers = ExtractionsResult["answers"];

/** An extractions client that answers `answers` and keeps the requests. */
function client(answers: Answers, extra: Partial<ExtractionsResult> = {}) {
  const requests: ExtractionsRequest[] = [];
  return {
    requests,
    async extract(request: ExtractionsRequest): Promise<ExtractionsResult | AiCallError> {
      requests.push(request);
      return { model: request.model, provider: "p", id: "g1", answers, usage: { input_tokens: 9, output_tokens: 4, cost: 0.002 }, ...extra };
    },
  };
}

const messages = [aiMessageFromText(AiRole.USER, "I prefer tea over coffee"), aiMessageFromText(AiRole.ASSISTANT, "Noted.")].map((message, index) => ({ ...message, id: `m-${index + 1}` }));

function callOf(operation: OperationId, input: unknown, options: Record<string, unknown> = {}): ExecutorCall<never> {
  return {
    operation,
    endpoint: Extraction,
    model: "ext:one",
    executor: { endpoint: Extraction, model: "ext:one" },
    prompt: { id: "op", text: undefined, guidance: undefined, version: "" },
    options,
    input,
    history: [],
    signal: new AbortController().signal,
  } as unknown as ExecutorCall<never>;
}

async function run(answers: Answers, call: ExecutorCall<never>, extra: Partial<ExtractionsResult> = {}) {
  const fake = client(answers, extra);
  const out = await extractionExecutor({ client: fake, redact: null }).run(call);
  return { fake, out };
}

const title = { messages, about: "" };
const extract = { messages, known: ["The user likes jazz"] };
const text = (value: string | null, confidence?: number) => ({ type: "text", value, ...(confidence === undefined ? {} : { confidence }) }) as unknown as Answers[string];
const list = (value: unknown, confidence?: number) => ({ type: "list", value, ...(confidence === undefined ? {} : { confidence }) }) as unknown as Answers[string];

describe("extractionExecutor: title.generate", () => {
  test("a text field gives the same typed value as the chat runner, with the least confidence and the cost", async () => {
    const { fake, out } = await run({ title: text("  Tea or coffee  ", 0.93) }, callOf(TITLE, title));
    const answer = out as ExecutorAnswer<unknown>;
    expect(AiTitleSchema.parse(answer.value)).toMatchObject({ text: "Tea or coffee", address: "ext:one" });
    expect(answer.confidence).toBe(0.93);
    expect(answer.cost).toBe(0.002);
    expect(fake.requests[0]?.fields).toMatchObject({ title: { type: "text" } });
    expect(fake.requests[0]?.state).toContain("I prefer tea over coffee");
  });

  test("a title with no confidence leaves the confidence out: the cascade then decides what it means", async () => {
    const { out } = await run({ title: text("Tea") }, callOf(TITLE, title));
    expect((out as ExecutorAnswer<unknown>).confidence).toBeUndefined();
  });
});

describe("extractionExecutor: memory.extract", () => {
  test("a list field gives facts of the first kind, from the last message, without the known ones", async () => {
    const { fake, out } = await run({ statements: list(["The user prefers tea", "the user likes jazz", "  "], 0.9) }, callOf(EXTRACT, extract, { kinds: ["preference", "fact"] }));
    const facts = AiFactsSchema.parse((out as ExecutorAnswer<unknown>).value);
    expect(facts.items).toEqual([{ kind: "preference", text: "The user prefers tea", fromMessages: ["m-2"], tags: [] }]);
    expect(fake.requests[0]?.fields).toMatchObject({ statements: { type: "list" } });
  });

  test("max_items caps the statements", async () => {
    const { out } = await run({ statements: list(["a one", "a two", "a three"]) }, callOf(EXTRACT, extract, { max_items: 2 }));
    expect(AiFactsSchema.parse((out as ExecutorAnswer<unknown>).value).items).toHaveLength(2);
  });

  test("none found is an answer: an empty list", async () => {
    const { out } = await run({ statements: list([]) }, callOf(EXTRACT, extract));
    expect(AiFactsSchema.parse((out as ExecutorAnswer<unknown>).value).items).toEqual([]);
  });
});

describe("extractionExecutor: an incomplete or invalid answer is an error, so the chain moves on", () => {
  test.each([
    { name: "no title (null)", operation: TITLE, input: title, answers: { title: text(null) } },
    { name: "an empty title", operation: TITLE, input: title, answers: { title: text("  ") } },
    { name: "a field of another kind", operation: TITLE, input: title, answers: { title: list(["x"]) } },
    { name: "a missing field", operation: TITLE, input: title, answers: {} },
    { name: "a confidence out of range", operation: TITLE, input: title, answers: { title: text("x", 1.5) } },
    { name: "no list (null)", operation: EXTRACT, input: extract, answers: { statements: list(null) } },
    { name: "a list of the wrong type", operation: EXTRACT, input: extract, answers: { statements: list("one") } },
  ])("$name", async ({ operation, input, answers }) => {
    const { out } = await run(answers as Answers, callOf(operation, input));
    expect(isAiCallError(out) && out.code).toBe(AiErrorCode.InvalidOutput);
  });

  test("a truncated state is incomplete", async () => {
    const { out } = await run({ title: text("x", 0.9) }, callOf(TITLE, title), { truncated: true });
    expect(isAiCallError(out) && out.code).toBe(AiErrorCode.InvalidOutput);
  });

  test("another operation is a request error", async () => {
    const { out } = await run({}, callOf(OPERATIONS["decisions.decide"].id, {}));
    expect(isAiCallError(out) && out.code).toBe(AiErrorCode.InvalidRequest);
  });
});

describe("the registration", () => {
  test("decisionExecutors gives the extractions entry when the client can extract, and none when it cannot", () => {
    expect(Object.keys(decisionExecutors({ client: client({}), redact: null }))).toEqual([Extraction]);
    expect(Object.keys(extractionExecutors({ client: {}, redact: null }))).toEqual([]);
  });
});
