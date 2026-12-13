import { describe, expect, test } from "bun:test";

import type { DecisionsRequest, DecisionsResult } from "@agent-harness/openrouter";

import { AiCallErrorKind } from "@agent-harness/core/Errors";
import type { AiCallError } from "@agent-harness/core/Errors";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { aiCallError, isAiCallError } from "@agent-harness/core/generation/index";
import { AiRole } from "@agent-harness/core/Messages";
import { aiMessageFromText } from "@agent-harness/core/Messages";
import { ENDPOINT_KINDS, OPERATIONS } from "@agent-harness/core/operations/Names";
import type { OperationId } from "@agent-harness/core/operations/Names";
import { decisionExecutor, decisionExecutors } from "@agent-harness/agent/operations/Decision";
import type { ExecutorAnswer, ExecutorCall } from "@agent-harness/agent/operations/Executor";

const { Decision } = ENDPOINT_KINDS;
const DECIDE = OPERATIONS["decisions.decide"].id;
const CLASSIFY = OPERATIONS["decisions.classify"].id;
const PERMISSION = OPERATIONS["permission.check"].id;
const RESOLVE = OPERATIONS["memory.resolve"].id;
const RECALL = OPERATIONS["memory.recall"].id;

type Answers = DecisionsResult["answers"];

/** A decision client that answers `answers` (or the error) and keeps the requests it was given. */
function client(reply: Answers | AiCallError) {
  const requests: DecisionsRequest[] = [];
  return {
    requests,
    async decide(request: DecisionsRequest): Promise<DecisionsResult | AiCallError> {
      requests.push(request);
      if ("kind" in reply && "code" in reply) {
        return reply as AiCallError;
      }
      return { model: request.model, provider: "p", id: "g1", answers: reply as Answers, usage: { input_tokens: 7, output_tokens: 3, cost: 0.001 } };
    },
  };
}

function callOf(operation: OperationId, input: unknown, extra: Record<string, unknown> = {}, history: ExecutorCall<unknown>["history"] = []): ExecutorCall<never> {
  return {
    operation,
    endpoint: Decision,
    model: "decider:one",
    executor: { endpoint: Decision, model: "decider:one", ...extra },
    prompt: { id: "op", text: undefined, guidance: undefined, version: "" },
    options: {},
    input,
    history,
    signal: new AbortController().signal,
  } as unknown as ExecutorCall<never>;
}

async function run(reply: Answers | AiCallError, call: ExecutorCall<never>) {
  const fake = client(reply);
  const out = await decisionExecutor({ client: fake, redact: null }).run(call);
  return { fake, out };
}

const context = [aiMessageFromText(AiRole.USER, "please delete the build folder")];

describe("decisionExecutor: a yes or no (decide and the permission check)", () => {
  const cases: { name: string; operation: OperationId; input: unknown; answers: Answers; yes: boolean; confidence: number }[] = [
    { name: "decide, a clear yes", operation: DECIDE, input: { question: "Is it safe?", context }, answers: { answer: { type: "noul", noul: 0.9 } }, yes: true, confidence: 0.9 },
    { name: "decide, a clear no", operation: DECIDE, input: { question: "Is it safe?", context }, answers: { answer: { type: "noul", noul: 0.1 } }, yes: false, confidence: 0.9 },
    { name: "permission, a yes with the model's own confidence", operation: PERMISSION, input: { question: "Allow rm?", context, tool: "bash", shape: "rm" }, answers: { answer: { type: "noul", noul: 0.8, confidence: 0.6 } }, yes: true, confidence: 0.6 },
  ];
  test.each(cases)("$name", async (c) => {
    const { fake, out } = await run(c.answers, callOf(c.operation, c.input));
    expect(isAiCallError(out)).toBe(false);
    const answer = out as ExecutorAnswer<{ yes: boolean; reason: string; address: string }>;
    expect(answer.value).toMatchObject({ yes: c.yes, reason: "", address: "decider:one" });
    expect(answer.confidence).toBeCloseTo(c.confidence);
    expect(answer.provider).toBe("p");
    expect(answer.cost).toBe(0.001);
    expect(answer.usage).toMatchObject({ inputTokens: 7, outputTokens: 3 });
    expect(fake.requests[0]?.questions["answer"]).toMatchObject({ type: "noul" });
    expect(fake.requests[0]?.model).toBe("decider:one");
  });

  test("the permission question carries the earlier verdicts, as the chat path asks it", async () => {
    const { fake } = await run({ answer: { type: "noul", noul: 0.9 } }, callOf(PERMISSION, { question: "Allow rm?", context: [], tool: "bash", shape: "rm" }, {}, [{ kind: "verdict", text: "allowed before" }]));
    const text = (fake.requests[0]?.questions["answer"] as { instructions: string }).instructions;
    expect(text).toContain("Allow rm?");
    expect(text).toContain("allowed before");
  });

  test("the entry may ask a yes or no as a choice, and not as a score", async () => {
    const asChoice = await run({ answer: { type: "choice", choice: "yes", probabilities: { yes: 0.95, no: 0.05 } } }, callOf(DECIDE, { question: "ok?", context }, { request: { question: "choice" } }));
    expect((asChoice.out as ExecutorAnswer<{ yes: boolean }>).value.yes).toBe(true);
    const asScore = await run({}, callOf(DECIDE, { question: "ok?", context }, { request: { question: "score" } }));
    expect(isAiCallError(asScore.out) && asScore.out.code).toBe(AiErrorCode.InvalidRequest);
  });
});

describe("decisionExecutor: an answer that is not a decision is an error, never a value", () => {
  const cases: { name: string; answers: Answers | AiCallError }[] = [
    { name: "a refusal", answers: { answer: { type: "refusal" } } as unknown as Answers },
    { name: "a missing answer", answers: {} },
    { name: "an answer of another kind", answers: { answer: { type: "choice", choice: "yes" } } as unknown as Answers },
    { name: "a probability out of range", answers: { answer: { type: "noul", noul: 1.5 } } as unknown as Answers },
    { name: "a confidence out of range", answers: { answer: { type: "noul", noul: 0.9, confidence: 3 } } as unknown as Answers },
    { name: "a call error", answers: aiCallError({ kind: AiCallErrorKind.Transport, code: AiErrorCode.Failed, message: "down", retryable: false }) },
  ];
  test.each(cases)("$name", async (c) => {
    const { out } = await run(c.answers, callOf(DECIDE, { question: "ok?", context }));
    expect(isAiCallError(out)).toBe(true);
  });

  test("a noul at exactly one half is not a yes or a no", async () => {
    const { out } = await run({ answer: { type: "noul", noul: 0.5, confidence: 0.5 } }, callOf(DECIDE, { question: "ok?", context }));
    expect(isAiCallError(out) && out.code).toBe(AiErrorCode.InvalidOutput);
  });
});

describe("decisionExecutor: classify", () => {
  test("a label of the set, with its confidence", async () => {
    const { fake, out } = await run(
      { answer: { type: "choice", choice: "bug", probabilities: { bug: 0.7, idea: 0.3 } } },
      callOf(CLASSIFY, { text: "it crashes", labels: ["bug", "idea"], fallback: null }),
    );
    expect((out as ExecutorAnswer<{ label: string }>).value).toMatchObject({ label: "bug", reason: "" });
    expect((out as ExecutorAnswer<unknown>).confidence).toBeCloseTo(0.7);
    expect(fake.requests[0]?.questions["answer"]).toMatchObject({ type: "choice", criteria: { bug: null, idea: null } });
  });

  test("a label outside the set is invalid", async () => {
    const { out } = await run({ answer: { type: "choice", choice: "other", probabilities: { bug: 0.5, idea: 0.5 } } }, callOf(CLASSIFY, { text: "x", labels: ["bug", "idea"], fallback: null }));
    expect(isAiCallError(out)).toBe(true);
  });

  test("a choice without a probability or a confidence has none to give", async () => {
    const { out } = await run({ answer: { type: "choice", choice: "bug" } }, callOf(CLASSIFY, { text: "x", labels: ["bug", "idea"], fallback: null }));
    expect(isAiCallError(out)).toBe(true);
  });
});

describe("decisionExecutor: memory.resolve asks one choice per kept fact", () => {
  const facts = [["f1", "fact", "likes tea"], ["f2", "fact", "lives in Rome"]] as const;
  test("the verdicts become same, updates and contradicts; the least confident one is the run's", async () => {
    const { fake, out } = await run(
      {
        f1: { type: "choice", choice: "same", probabilities: { same: 0.9, different: 0.1 } },
        f2: { type: "choice", choice: "contradicts", probabilities: { contradicts: 0.6, different: 0.4 } },
      } as unknown as Answers,
      callOf(RESOLVE, { statement: "likes tea", facts }),
    );
    expect(Object.keys(fake.requests[0]?.questions ?? {})).toEqual(["f1", "f2"]);
    expect((out as ExecutorAnswer<unknown>).value).toMatchObject({ same: ["f1"], updates: [], contradicts: ["f2"] });
    expect((out as ExecutorAnswer<unknown>).confidence).toBeCloseTo(0.6);
  });

  test("no facts is a request error", async () => {
    const { out } = await run({}, callOf(RESOLVE, { statement: "x", facts: [] }));
    expect(isAiCallError(out) && out.code).toBe(AiErrorCode.InvalidRequest);
  });
});

describe("decisionExecutor: what it does not run", () => {
  test("recall is a rerank, not a question", async () => {
    const { out } = await run({}, callOf(RECALL, { incoming: "x", candidates: [] }));
    expect(isAiCallError(out) && out.code).toBe(AiErrorCode.InvalidRequest);
  });

  test("the answer carries the features kept for replay, scrubbed by the run", async () => {
    const { out } = await run({ answer: { type: "noul", noul: 0.9 } }, callOf(DECIDE, { question: "ok?", context }));
    expect((out as ExecutorAnswer<unknown>).features).toMatchObject({ kind: "noul", question: "ok?" });
  });
});

describe("decisionExecutors", () => {
  test("a client that can decide and rerank gives both entries; chat only gives none", () => {
    const both = decisionExecutors({ client: { decide: async () => ({}), rerank: async () => ({}) }, redact: null });
    expect(Object.keys(both).sort()).toEqual([ENDPOINT_KINDS.Rerank, Decision].sort());
    expect(decisionExecutors({ client: {}, redact: null })).toEqual({});
  });
});
