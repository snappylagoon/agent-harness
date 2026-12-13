import { describe, expect, test } from "bun:test";

import type { DecisionsRequest } from "@agent-harness/openrouter";

import type { DecisionCallOptions, DecisionHow, DecisionsOutcome } from "@agent-harness/core";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { isAiCallError } from "@agent-harness/core/generation/index";
import { ENDPOINT_KINDS, OPERATIONS } from "@agent-harness/core/operations/Names";
import type { OperationId } from "@agent-harness/core/operations/Names";
import { OperationAttemptStatus, OperationRunStatus, OperationTrigger } from "@agent-harness/core/operations/Run";
import { decisionExecutor } from "@agent-harness/agent/operations/Decision";
import type { ExecutorAnswer, ExecutorCall, IOperationExecutor } from "@agent-harness/agent/operations/Executor";
import { runOperation } from "@agent-harness/agent/operations/RunOperation";
import type { OperationContext } from "@agent-harness/agent/operations/RunOperation";
import type { ExecutorSettings } from "@agent-harness/agent/records/Settings";

const { Chat, Decision } = ENDPOINT_KINDS;
const DECIDE = OPERATIONS["decisions.decide"].id;
const CLASSIFY = OPERATIONS["decisions.classify"].id;
const LABELLED = { text: "x", labels: ["bug", "idea"], fallback: null };
const MODEL = "decider:one";

type Answers = DecisionsOutcome["answers"];
const YES: Answers = { answer: { type: "noul", noul: 0.9, confidence: 0.9 } };
const NO_CONFIDENCE: Answers = { answer: { type: "choice", choice: "bug" } };

/** A decider that answers `answers` with `how` (none: a native answer) and keeps the options it was given. */
function decider(answers: Answers, how?: DecisionHow) {
  const options: (DecisionCallOptions | undefined)[] = [];
  return {
    options,
    async decide(request: DecisionsRequest, _signal?: AbortSignal, call?: DecisionCallOptions): Promise<DecisionsOutcome> {
      options.push(call);
      return { model: request.model, provider: "p", id: "g1", answers, usage: { input_tokens: 7, output_tokens: 3, cost: 0.001 }, ...(how === undefined ? {} : { how }) };
    },
  };
}

function callOf(request?: Record<string, unknown>, operation: OperationId = DECIDE, input: unknown = { question: "Is it safe?", context: [] }): ExecutorCall<never> {
  return {
    operation,
    endpoint: Decision,
    model: MODEL,
    executor: { endpoint: Decision, model: MODEL, ...(request === undefined ? {} : { request }) },
    prompt: { id: "op", text: undefined, guidance: undefined, version: "" },
    options: {},
    input,
    history: [],
    signal: new AbortController().signal,
  } as unknown as ExecutorCall<never>;
}

describe("decision attempt features: how the answer was produced", () => {
  const cases: { name: string; how?: DecisionHow; expected: Record<string, string>; absent: string[] }[] = [
    { name: "native", expected: { via: "native" }, absent: ["parse", "emulated_by"] },
    { name: "structured, json", how: { mode: "structured", parse: "json" }, expected: { via: "structured", parse: "json", emulated_by: MODEL }, absent: [] },
    { name: "plain, json", how: { mode: "plain", parse: "json" }, expected: { via: "plain", parse: "json", emulated_by: MODEL }, absent: [] },
    { name: "plain, fence", how: { mode: "plain", parse: "fence" }, expected: { via: "plain", parse: "fence", emulated_by: MODEL }, absent: [] },
    { name: "plain, embedded", how: { mode: "plain", parse: "embedded" }, expected: { via: "plain", parse: "embedded", emulated_by: MODEL }, absent: [] },
    { name: "plain, retry", how: { mode: "plain", parse: "retry" }, expected: { via: "plain", parse: "retry", emulated_by: MODEL }, absent: [] },
  ];
  test.each(cases)("$name", async (c) => {
    const out = await decisionExecutor({ client: decider(YES, c.how), redact: null }).run(callOf());
    expect(isAiCallError(out)).toBe(false);
    const answer = out as ExecutorAnswer<unknown>;
    expect(answer.features).toMatchObject(c.expected);
    for (const key of c.absent) {
      expect(answer.features).not.toHaveProperty(key);
    }
    expect(answer.cost).toBe(0.001);
  });
});

describe("decision executor: json_mode reaches the client", () => {
  const cases: { name: string; request?: Record<string, unknown>; options?: DecisionCallOptions }[] = [
    { name: "absent", options: undefined },
    { name: "auto", request: { json_mode: "auto" }, options: { jsonMode: "auto" } },
    { name: "structured", request: { json_mode: "structured" }, options: { jsonMode: "structured" } },
    { name: "plain", request: { json_mode: "plain" }, options: { jsonMode: "plain" } },
  ];
  test.each(cases)("$name", async (c) => {
    const fake = decider(YES);
    await decisionExecutor({ client: fake, redact: null }).run(callOf(c.request));
    expect(fake.options).toEqual([c.options]);
  });
});

describe("a plain answer with no confidence", () => {
  test("is invalid_output, and the chain falls through to the chat entry", async () => {
    const decide = decisionExecutor({ client: decider(NO_CONFIDENCE, { mode: "plain", parse: "json" }), redact: null });
    expect(await decide.run(callOf(undefined, CLASSIFY, LABELLED))).toMatchObject({ code: AiErrorCode.InvalidOutput });

    const chatCalls: string[] = [];
    const chat: IOperationExecutor<string, string> = {
      async run() {
        chatCalls.push("chat");
        return { value: "yes", usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, units: [] } };
      },
    };
    const chain = [{ endpoint: Decision, model: MODEL }, { endpoint: Chat, model: "inherit" }] as ExecutorSettings[];
    const context: OperationContext = {
      tenant: "t",
      sessionId: "s1",
      timelineId: "tl1",
      turnId: "turn1",
      trigger: OperationTrigger.Turn,
      node: "test",
      operations: { decisions: { executors: chain } },
      main: "main:model",
      executors: { [Decision]: decide as unknown as IOperationExecutor<unknown, unknown>, [Chat]: chat as unknown as IOperationExecutor<unknown, unknown> },
      emit: async () => undefined,
    };
    const out = await runOperation({ id: CLASSIFY, accepts: () => true }, LABELLED, context);
    expect(chatCalls).toEqual(["chat"]);
    expect(out.run.status).toBe(OperationRunStatus.Ok);
    expect(out.attempts.map((a) => a.status)).toEqual([OperationAttemptStatus.Failed, OperationAttemptStatus.Ok]);
  });
});
