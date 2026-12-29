import { describe, expect, test } from "bun:test";

import { AiRole, aiMessageText } from "@agent-harness/core/Messages";
import { AiCallErrorKind } from "@agent-harness/core/Errors";
import { isAiCallError } from "@agent-harness/core/generation/index";
import { AiToolCallState } from "@agent-harness/agent/tools/Call";
import { DEFAULT_EXECUTORS, OperationsSettingsSchema, executorModelFor, operationSettings } from "@agent-harness/agent/records/Settings";
import { AiAgentConfigSchema, aiAgentConfigNarrowedBy, aiAgentConfigOverriddenBy, aiAgentConfigKnobs, resolveWaitSettings } from "@agent-harness/agent/records/AgentConfig";
import { callsOf } from "@agent-harness/agent/records/Calls";
import { AiCauseCode, causeOfEnd, causeOfError, safeCause, turnCause } from "@agent-harness/agent/records/Cause";
import {
  AiAgentContextSchema,
  AiBudgetDimension,
  AiLoopBudgetSchema,
  AiTurnSpendSchema,
  RESUME,
  aiAgentContextAppended,
  aiAgentContextCloseOpenToolCalls,
  aiAgentContextEstimatedTokens,
  aiAgentContextTokenFactor,
  aiAgentContextSentMessages,
  aiAgentContextToContext,
  aiAgentContextWithTurn,
  aiTurnSpendBudgetedTokens,
  aiTurnSpendWithUsage,
} from "@agent-harness/agent/records/Context";
import {
  AiApprovalExtension,
  AiContextCompactedExtension,
  AiGeneratedExtension,
  AiSummarizedExtension,
  AiToolClosedSchema,
  AiToolsDeclaredSchema,
  AiToolDispatchedExtension,
  AiToolRepairedExtension,
  hiddenIds,
  standingApproval,
  stepMessage,
  usageByCaller,
} from "@agent-harness/agent/records/Messages";
import { decimalAdd } from "@agent-harness/agent/records/Money";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { promptTokens } from "@agent-harness/core";
import { AiMemoryRecalledSchema, budgeted, recallMessage, recalledText, RECALL_MESSAGE_ID } from "@agent-harness/agent/records/Recall";
import { AiSuspensionSchema } from "@agent-harness/agent/records/Suspension";
import { AiAgentResponseSchema, aiAgentResponseOutputText } from "@agent-harness/agent/Response";
import { AiAgentRequestSchema } from "@agent-harness/agent/Request";
import { refusal } from "../core/support";
import { AT, SETTINGS, answering, assistant, asking, contextOf, user } from "./support";

const usage = (inputTokens: number, outputTokens: number): object => ({ inputTokens, outputTokens });

describe("AiLoopBudget", () => {
  test.each(["maxSteps", "maxTotalTokens", "maxSeconds", "maxCostUsd", "maxOperationTokens"] as const)("%s: unset is no limit, null is no limit, a number is kept", (key) => {
    const read = (input: Record<string, unknown>): unknown => (AiLoopBudgetSchema.parse(input) as Record<string, unknown>)[key];
    expect([read({}), read({ [key]: null }), read({ [key]: 7 })]).toEqual([null, null, 7]);
  });

  test("refuses a bound it cannot hold", () => {
    expect(AiLoopBudgetSchema.safeParse({ maxSteps: 0 }).success).toBe(false);
    expect(AiLoopBudgetSchema.safeParse({ maxSeconds: 0 }).success).toBe(false);
  });
});

describe("AiTurnSpend", () => {
  test("adds usage and costs exactly, and an unpriced call adds no cost", () => {
    let spend = AiTurnSpendSchema.parse({});
    spend = aiTurnSpendWithUsage(spend, AiTurnSpendSchema.parse({ usage: usage(10, 5) }).usage, "0.1");
    spend = aiTurnSpendWithUsage(spend, AiTurnSpendSchema.parse({ usage: usage(1, 1) }).usage, "0.2");
    expect(spend.costUsd).toBe("0.3");
    expect(spend.usage.inputTokens).toBe(11);
    const unpriced = aiTurnSpendWithUsage(AiTurnSpendSchema.parse({}), spend.usage);
    expect(unpriced.costUsd).toBeNull();
  });

  test("the budgeted tokens count the cache only when the budget says so", () => {
    const spend = AiTurnSpendSchema.parse({ usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 100 } });
    expect(aiTurnSpendBudgetedTokens(spend, AiLoopBudgetSchema.parse({}))).toBe(15);
    expect(aiTurnSpendBudgetedTokens(spend, AiLoopBudgetSchema.parse({ countCachedTokens: true }))).toBe(115);
  });

  test("decimals add without float drift", () => {
    expect(decimalAdd("0.1", "0.2")).toBe("0.3");
    expect(decimalAdd("1", "0.000001")).toBe("1.000001");
  });
});

describe("AiAgentContext", () => {
  test("accepts a turn that is the end of the transcript", () => {
    const context = contextOf([user("u0"), assistant("a0"), user("u1")]);
    expect(context.turn.messages.map((m) => m.id)).toEqual(["u1"]);
  });

  test("refuses a turn that is not the end of the transcript", () => {
    const messages = [user("u0"), assistant("a0"), user("u1")];
    const result = refusal(AiAgentContextSchema, {
      messages,
      settings: SETTINGS,
      turn: { messages: [user("other")], settings: SETTINGS, turnId: "t", startedAt: AT },
    });
    expect(result).toBe("the turn's messages must be the end of the transcript");
  });

  test("refuses a turn run with other settings", () => {
    const messages = [user("u1")];
    const result = refusal(AiAgentContextSchema, {
      messages,
      settings: SETTINGS,
      turn: { messages, settings: { ...SETTINGS, maxOutputTokens: 5 }, turnId: "t", startedAt: AT },
    });
    expect(result).toBe("the turn runs with the context's settings");
  });

  test("a turn carries no system message and no tools", () => {
    const messages = [user("u1")];
    const system = { id: "s", role: AiRole.SYSTEM, content: [{ kind: "text", text: "be brief" }], caller: null };
    const result = refusal(AiAgentContextSchema, {
      messages,
      settings: SETTINGS,
      turn: { messages, settings: SETTINGS, turnId: "t", startedAt: AT, system },
    });
    expect(result).toBe("a turn carries no system message and no tools: they are the context's");
  });

  test("core's conversation rules hold: the first message is the user's", () => {
    const messages = [assistant("a0")];
    expect(
      refusal(AiAgentContextSchema, {
        messages,
        settings: SETTINGS,
        turn: { messages, settings: SETTINGS, turnId: "t", startedAt: AT },
      }),
    ).toBe("the first message must be from the user");
  });

  test("plain settings are lifted, and operations survive", () => {
    const context = contextOf([user("u1")]);
    expect(context.settings.operations).toEqual({});
    const withOps = AiAgentContextSchema.parse({
      ...context,
      settings: { ...SETTINGS, operations: { model: "p:small", title: { budget: { max_tokens: 100 } } } },
      turn: { ...context.turn, settings: { ...SETTINGS, operations: { model: "p:small", title: { budget: { max_tokens: 100 } } } } },
    });
    expect(withOps.settings.operations.title?.budget?.max_tokens).toBe(100);
  });

  test("appended adds the message to the transcript and the turn at once", () => {
    const context = aiAgentContextAppended(contextOf([user("u1")]), assistant("a1"));
    expect(context.messages.map((m) => m.id)).toEqual(["u1", "a1"]);
    expect(context.turn.messages.map((m) => m.id)).toEqual(["u1", "a1"]);
  });

  test("withTurn refuses to change the turn's messages", () => {
    const context = contextOf([user("u1")]);
    expect(() => aiAgentContextWithTurn(context, { messages: [] } as never)).toThrow("appended()");
    const stepped = aiAgentContextWithTurn(context, { spend: AiTurnSpendSchema.parse({ steps: 3 }) });
    expect(stepped.turn.spend.steps).toBe(3);
  });

  test("closeOpenToolCalls answers the open calls on both, and is a no-op when nothing is open", () => {
    const context = contextOf([user("u1"), asking("a1", { c1: "lookup" })], 2);
    const closed = aiAgentContextCloseOpenToolCalls(context, "stopped", { messageId: "closing" });
    expect(closed.messages.at(-1)?.id).toBe("closing");
    expect(closed.turn.messages.at(-1)?.id).toBe("closing");
    expect(aiAgentContextCloseOpenToolCalls(closed, "again")).toBe(closed);
  });

  test("refuses skills that need parameters, and duplicate names", () => {
    const skill = (extra: object = {}): object => ({ name: "s", description: "d", template: "hello", directory: "/s", ...extra });
    const base = contextOf([user("u1")]);
    const withSkills = (skills: object[]): unknown => ({ ...base, skills });
    expect(refusal(AiAgentContextSchema, withSkills([skill(), skill()]))).toBe("skill names must be unique");
    expect(
      refusal(AiAgentContextSchema, withSkills([skill({ template: "hi $who", parameters: [{ name: "who", description: "x" }] })])),
    ).toBe("skills ['s'] declare required parameters, which nothing can supply yet");
  });
});

describe("toContext", () => {
  test("drops step messages, and renders skills into the system message after the agent's own", () => {
    const system = { id: "sys", role: AiRole.SYSTEM, content: [{ kind: "text", text: "be brief" }], caller: null };
    const note = stepMessage([AiToolsDeclaredSchema.parse({})], { id: "st" });
    const context = contextOf([user("u1"), note], 2, {
      system,
      skills: [{ name: "s", description: "d", template: "skill body", directory: "/s" }],
    });
    const sent = aiAgentContextToContext(context);
    expect(isAiCallError(sent)).toBe(false);
    if (isAiCallError(sent)) {
      return;
    }
    expect(sent.messages.map((m) => m.id)).toEqual(["u1"]);
    expect(sent.system?.id).toBe("sys");
    expect(aiMessageText(sent.system!)).toBe("be brief\n\nskill body");
    expect("operations" in sent.settings).toBe(false);
  });

  test("an on-demand skill is listed, not rendered", () => {
    const context = contextOf([user("u1")], 1, {
      skills: [{ name: "big", description: "a big one", template: "secret body", directory: "/b", loading: "on_demand" }],
    });
    const sent = aiAgentContextToContext(context);
    if (isAiCallError(sent)) {
      throw new Error("expected a context");
    }
    const text = aiMessageText(sent.system!);
    expect(text).toContain("- name: big");
    expect(text).not.toContain("secret body");
  });

  test("puts RESUME between two assistant messages and after a trailing one when asked", () => {
    const context = contextOf([user("u1"), assistant("a1"), assistant("a2")], 3);
    const sent = aiAgentContextToContext(context, { resume: "go on" });
    if (isAiCallError(sent)) {
      throw new Error("expected a context");
    }
    expect(sent.messages.map((m) => aiMessageText(m))).toEqual(["hi", "ok", RESUME, "ok", "go on"]);
  });

  describe("recalled facts replay with their turn", () => {
    const recalled = (statement: string) =>
      stepMessage([AiMemoryRecalledSchema.parse({ node: "recall", facts: [{ id: "f1", kind: "decision", statement }] })]);
    const nothing = stepMessage([AiMemoryRecalledSchema.parse({ node: "recall" })]);
    const summaryOf = (covers: string[]) =>
      stepMessage([AiSummarizedExtension.schema.parse({ node: "n", summaryMessageId: "sum", covers, address: "p:m", usage: usage(1, 1) })]);
    const ids = (messages: Parameters<typeof contextOf>[0], turnLength: number): string[] => {
      const sent = aiAgentContextToContext(contextOf(messages, turnLength));
      if (isAiCallError(sent)) {
        throw new Error("expected a context");
      }
      return sent.messages.map((m) => m.id ?? "");
    };
    const R = (before: string): string => `${RECALL_MESSAGE_ID}:${before}`;

    test.each([
      ["the turn in flight: before its first message", [user("u0"), assistant("a0"), user("u1"), recalled("use bun")], 2, ["u0", "a0", R("u1"), "u1"]],
      ["a finished turn: still before its first message, after the tool loop and the answer", [user("u0"), recalled("use bun"), assistant("a0"), user("u1")], 1, [R("u0"), "u0", "a0", "u1"]],
      ["a turn that recalled nothing: nothing is inserted", [user("u0"), nothing, assistant("a0"), user("u1")], 1, ["u0", "a0", "u1"]],
      ["a turn with no record: nothing is inserted", [user("u0"), assistant("a0"), user("u1")], 1, ["u0", "a0", "u1"]],
      [
        "two turns that recalled: each has its own message",
        [user("u0"), recalled("use bun"), assistant("a0"), user("u1"), recalled("use pg")],
        2,
        [R("u0"), "u0", "a0", R("u1"), "u1"],
      ],
      [
        "a summary that covers the turn takes its recall with it",
        [user("u0"), recalled("use bun"), assistant("a0"), user("u1"), user("sum", "s"), summaryOf(["u0", "a0"])],
        2,
        ["sum", "u1"],
      ],
    ])("%s", (_name, messages, turnLength, expected) => {
      expect(ids(messages, turnLength)).toEqual(expected);
    });

    test("the next turn's request holds the previous request's bytes, recall included, as its prefix", () => {
      const request = (messages: Parameters<typeof contextOf>[0], turnLength: number) => {
        const sent = aiAgentContextToContext(contextOf(messages, turnLength));
        if (isAiCallError(sent)) {
          throw new Error("expected a context");
        }
        return JSON.stringify(sent.messages);
      };
      const turn1 = [user("u0"), recalled("use bun")];
      const first = JSON.parse(request(turn1, 2)) as unknown[];
      const second = JSON.parse(request([...turn1, assistant("a0"), user("u1")], 1)) as unknown[];
      expect(second.slice(0, first.length)).toEqual(first);
      expect(second).toHaveLength(first.length + 2);
    });

    test("the recalled text is the one message the model was told, never a stored transcript message", () => {
      const context = contextOf([user("u0"), assistant("a0"), user("u1"), recalled("use bun")], 2);
      const sent = aiAgentContextToContext(context);
      if (isAiCallError(sent)) {
        throw new Error("expected a context");
      }
      expect(aiMessageText(sent.messages[2]!)).toContain("- (decision) use bun");
      expect(context.messages.some((m) => m.id?.startsWith(RECALL_MESSAGE_ID))).toBe(false);
    });
  });

  test("a value that will not build is returned as invalid_context, never thrown", () => {
    const context = contextOf([user("u1")]);
    const failing = aiAgentContextToContext(context, {
      tools: [
        { name: "t", description: "d", inputSchema: { type: "object" } },
        { name: "t", description: "d", inputSchema: { type: "object" } },
      ],
    });
    expect(isAiCallError(failing) && failing.code).toBe("invalid_context");
    expect(isAiCallError(failing) && failing.kind).toBe(AiCallErrorKind.Request);
  });
});

describe("the step records", () => {
  test("a repair hides the failed attempt, and a summary hides what it covers and is shown first", () => {
    const repaired = stepMessage([AiToolRepairedExtension.schema.parse({ failed: ["c1"], by: ["c2"], hides: ["a1"] })], { id: "st1" });
    expect([...hiddenIds([repaired])]).toEqual(["a1"]);

    const summary = { ...user("sum", "a summary") };
    const record = stepMessage(
      [AiSummarizedExtension.schema.parse({ node: "n", summaryMessageId: "sum", covers: ["u1", "a1"], address: "p:m", usage: usage(1, 1) })],
      { id: "st2" },
    );
    const context = contextOf([user("u1"), assistant("a1"), user("u2"), summary, record], 5);
    expect(aiAgentContextSentMessages(context).map((m) => m.id)).toEqual(["sum", "u2"]);
  });

  test("estimated tokens start from the provider's last count and add what came after", () => {
    const generated = stepMessage(
      [AiGeneratedExtension.schema.parse({ stopReason: "end_turn", usage: usage(100, 20), model: "p:m" })],
      { id: "g" },
    );
    const context = contextOf([user("u1"), assistant("a1"), generated, user("u2", "x".repeat(40))], 4);
    expect(aiAgentContextEstimatedTokens(context)).toBe(120 + 5 + 4);
  });

  // One sent message counts 1,000 tokens here. Each pair of numbers is a call: the messages before its reply, and
  // the input the provider reported for it.
  test.each([
    ["no call yet", [], 1],
    ["one small call: the request overhead hides the tokenizer", [[1, 9_000]], 1],
    ["one large call", [[3, 7_500]], 2.5],
    ["two calls: the fixed overhead cancels", [[1, 3_000], [3, 7_000]], 2],
    ["never under one", [[3, 900]], 1],
    ["never over three", [[1, 1_000], [3, 90_000]], 3],
  ] as const)("the token factor comes from the provider's counts: %s", (_name, calls, factor) => {
    const messages = calls.flatMap(([before, input], at) => {
      const from = at === 0 ? 0 : calls[at - 1]![0] + 1;
      const added = Array.from({ length: before - from }, (_, n) => user(`u${at}-${n}`));
      const generated = AiGeneratedExtension.schema.parse({ stopReason: "end_turn", usage: usage(input, 1), model: "p:m" });
      return [...added, assistant(`a${at}`), stepMessage([generated], { id: `g${at}` })];
    });
    const context = contextOf(messages.length === 0 ? [user("u1")] : messages, messages.length === 0 ? 1 : messages.length);
    expect(aiAgentContextTokenFactor(context, (counted) => counted.length * 1_000)).toBe(factor);
  });

  test("output usage without a prompt count leaves the visible history in the estimate", () => {
    const generated = stepMessage(
      [AiGeneratedExtension.schema.parse({ stopReason: "end_turn", usage: usage(0, 20), model: "p:m" })],
      { id: "g" },
    );
    const messages = [user("u1", " a".repeat(200)), assistant("a1")];
    expect(aiAgentContextEstimatedTokens(contextOf([...messages, generated], 3)))
      .toBe(aiAgentContextEstimatedTokens(contextOf(messages, 2)));
  });

  test("usage is summed by whom each step was for", () => {
    const generated = AiGeneratedExtension.schema.parse({ stopReason: "end_turn", usage: usage(1, 1), model: "p:m" });
    const ada = { ...stepMessage([generated], { id: "g1" }), caller: { id: "ada", name: null, kind: "user" as const } };
    const anon = stepMessage([generated], { id: "g2" });
    const totals = usageByCaller([ada, ada, anon]);
    expect(totals.get("ada")?.inputTokens).toBe(2);
    expect(totals.get(null)?.inputTokens).toBe(1);
  });

  test("a standing approval is the giver's, for the session or this turn", () => {
    const approved = (id: string, by: string, duration: string | null): ReturnType<typeof stepMessage> =>
      stepMessage([AiApprovalExtension.schema.parse({ toolUseId: id, approved: true, by, tool: "write", duration })], { id: `s-${id}` });
    const earlier = approved("c0", "ada", "session");
    const turnOnly = approved("c1", "ada", "turn");
    const callOnly = approved("c2", "ada", null);
    const history = [user("u0"), earlier, user("u1"), turnOnly, callOnly];
    expect(standingApproval(history, history.slice(2), "write", "ada")?.toolUseId).toBe("c1");
    expect(standingApproval(history, history.slice(2), "write", "bob")).toBeNull();
    expect(standingApproval(history, history.slice(4), "write", "ada")?.toolUseId).toBe("c0");
  });
});

describe("callsOf", () => {
  const dispatched = (id: string): ReturnType<typeof stepMessage> =>
    stepMessage([AiToolDispatchedExtension.schema.parse({ toolUseId: id, at: AT })]);

  test("computes each call's state from the transcript", () => {
    const messages = [
      user("u1"),
      asking("a1", { c1: "lookup", c2: "write", c3: "slow", c4: "gone" }),
      stepMessage([
        AiApprovalExtension.schema.parse({ toolUseId: "c2", approved: false, reason: "no thanks" }),
        AiToolDispatchedExtension.schema.parse({ toolUseId: "c3", at: AT }),
        AiToolClosedSchema.parse({ toolUseId: "c4", reason: "lost", failed: true }),
      ]),
      answering("t1", ["c1"]),
    ];
    const calls = callsOf(messages);
    const by = Object.fromEntries(calls.map((call) => [call.toolUseId, call]));
    expect(by.c1?.state).toBe(AiToolCallState.Succeeded);
    expect(by.c1?.resultMessageId).toBe("t1");
    expect(by.c2?.state).toBe(AiToolCallState.Denied);
    expect(by.c2?.error?.message).toBe("no thanks");
    expect(by.c3?.state).toBe(AiToolCallState.Running);
    expect(by.c3?.dispatchedAt).toEqual(AT);
    expect(by.c4?.state).toBe(AiToolCallState.Failed);
    expect(by.c4?.error?.code).toBe("executor_lost");
  });

  test("a second dispatch is the next attempt, and no tool-asking message means no calls", () => {
    const messages = [user("u1"), asking("a1", { c1: "t" }), dispatched("c1"), dispatched("c1")];
    expect(callsOf(messages)[0]?.attempt).toBe(2);
    expect(callsOf([user("u1"), assistant("a1")])).toEqual([]);
  });

  test("only the latest batch is read", () => {
    const messages = [user("u1"), asking("a1", { c1: "t" }), answering("t1", ["c1"]), asking("a2", { c9: "t" })];
    expect(callsOf(messages).map((call) => call.toolUseId)).toEqual(["c9"]);
  });
});

describe("recall", () => {
  const candidate = (id: string, statement: string, relevance: number | null): object => ({ id, kind: "fact", statement, relevance });

  test("budgeted keeps the most relevant, skips one too long for what is left, and stops at maxItems", () => {
    const long = "x".repeat(400);
    const chosen = [
      candidate("a", "short a", 0.1),
      candidate("b", "short b", 0.9),
      candidate("c", long, 0.5),
      candidate("d", "short d", null),
    ] as never[];
    const kept = budgeted(chosen, 10, 60).map((c) => c.id);
    expect(kept).toEqual(["b", "a", "d"]);
    expect(budgeted(chosen, 1, 1000).map((c) => c.id)).toEqual(["b"]);
  });

  test.each([
    ["English prose", "uses postgres for the main store ".repeat(2)],
    ["CJK", "\u6570\u636e\u5e93".repeat(27)],
    ["emoji", "\u{1F600}".repeat(40)],
  ])("recall budgets the rendered %s text including the lead", (_name, statement) => {
    const fact = { id: "a", kind: "fact", statement, relevance: 0.5 };
    const tokens = promptTokens(recalledText([fact]));
    expect(budgeted([fact], 5, tokens)).toHaveLength(1);
    expect(budgeted([fact], 5, tokens - 1)).toHaveLength(0);
  });

  test("a record that chose nothing injects nothing", () => {
    expect(recallMessage(AiMemoryRecalledSchema.parse({ node: "n" }))).toBeNull();
  });
});

describe("AiTurnCause", () => {
  test("a known code takes its category, message and retryability from the vocabulary", () => {
    const cause = turnCause(AiCauseCode.ModelThrottled, null, { source: "x" });
    expect(cause.category).toBe("model");
    expect(cause.retryable).toBe(true);
    expect(cause.message).toContain("throttling");
    expect(turnCause(AiCauseCode.BudgetSteps, null, { source: "x" }).retryable).toBe(false);
  });

  test("a newer code is kept, and detail is made JSON with nulls left out", () => {
    const cause = turnCause("brand_new", null, { source: "x", detail: { when: AT, gone: null, kept: 1 } });
    expect(cause.code).toBe("brand_new");
    expect(cause.category).toBe("internal");
    expect(cause.detail).toEqual({ when: AT.toISOString(), kept: 1 });
  });

  test("a provider's own code is mapped, and kept in the detail", () => {
    const error = { kind: AiCallErrorKind.Throttle, code: "ThrottlingException", message: "slow down", retryable: true, partial: null };
    const cause = causeOfError(error, { source: "node" });
    expect(cause.code).toBe("model_throttled");
    expect(cause.detail).toEqual({ error_kind: "throttle", provider_code: "ThrottlingException" });
    expect(cause.message).toBe("slow down");
    const loop = causeOfError({ ...error, kind: AiCallErrorKind.Transport, code: "timeout", retryable: false }, { source: "node" });
    expect(loop.detail.error_code).toBe("timeout");
    expect(loop.retryable).toBe(false);
  });

  test("an unknown request error is a provider refusal when named like one, else the loop's own bug", () => {
    const request = { kind: AiCallErrorKind.Request, message: "", retryable: false, partial: null };
    expect(causeOfError({ ...request, code: "WeirdException" }, { source: "s" }).code).toBe("model_refused_request");
    expect(causeOfError({ ...request, code: "weird" }, { source: "s" }).code).toBe("internal_error");
  });

  test("completed and suspended have none; canceled is by the user; an exhausted turn says what it spent", () => {
    expect(causeOfEnd(AiTurnOutcome.Completed, { source: "s" })).toBeNull();
    expect(causeOfEnd(AiTurnOutcome.Suspended, { source: "s" })).toBeNull();
    expect(causeOfEnd(AiTurnOutcome.Canceled, { source: "s", reason: "stop it" })?.message).toBe("The turn was canceled: stop it");
    const context = contextOf([user("u1")]);
    const spent = aiAgentContextWithTurn({ ...context, budget: AiLoopBudgetSchema.parse({ maxSteps: 10 }) }, { spend: AiTurnSpendSchema.parse({ steps: 10 }) });
    const cause = causeOfEnd(AiTurnOutcome.Exhausted, { source: "graph.budget", exhaustedBy: AiBudgetDimension.Steps, context: spent });
    expect(cause?.message).toBe("Out of steps: 10 of 10 used. Raise max_steps, or ask for less at once.");
    expect(cause?.detail).toEqual({ dimension: "steps", budget: 10, spent: 10 });
  });

  test("an answer cut off by the output cap is output_truncated, whatever budget ran out", () => {
    const generated = stepMessage([AiGeneratedExtension.schema.parse({ stopReason: "max_tokens", usage: usage(1, 1), model: "p:m" })]);
    const context = contextOf([user("u1"), assistant("a1"), generated], 3);
    const cause = causeOfEnd(AiTurnOutcome.Exhausted, { source: "s", exhaustedBy: AiBudgetDimension.Tokens, context });
    expect(cause?.code).toBe("output_truncated");
    expect(cause?.message).toContain("(100 tokens)");
  });

  test("labelling never throws into a turn", () => {
    const cause = safeCause(
      () => {
        throw new TypeError("boom");
      },
      { where: "node:x" },
    );
    expect(cause?.code).toBe("internal_error");
    expect(cause?.detail).toEqual({ missing_cause: "node:x", exception: "TypeError" });
  });
});

describe("AiAgentResponse", () => {
  const base = (extra: object = {}): object => ({
    id: "t1",
    agent: { id: "a", name: "agent" },
    status: "completed",
    model: "p:m",
    createdAt: AT,
    endedAt: AT,
    context: contextOf([user("u1")]),
    ...extra,
  });
  const failure = { kind: "request", code: "unknown_model", message: "no such model", retryable: false };

  test("a completed response has an answer and no cause", () => {
    const response = AiAgentResponseSchema.parse(base({ answer: assistant("a1", "done") }));
    expect(response.cause).toBeNull();
    expect(aiAgentResponseOutputText(response)).toBe("done");
  });

  test("a failed one without a cause is given one from its error", () => {
    const response = AiAgentResponseSchema.parse(base({ status: "failed", error: failure }));
    expect(response.cause?.code).toBe("invalid_request");
    expect(response.cause?.source).toBe("response");
  });

  test("a canceled or exhausted one without a cause is given one too", () => {
    expect(AiAgentResponseSchema.parse(base({ status: "canceled", reason: "stop" })).cause?.code).toBe("canceled_by_user");
    const exhausted = AiAgentResponseSchema.parse(base({ status: "exhausted", exhaustedBy: "cost" }));
    expect(exhausted.cause?.code).toBe("budget_cost");
  });

  test("status and its detail agree", () => {
    expect(refusal(AiAgentResponseSchema, base({ cause: { category: "internal", code: "x", message: "m", retryable: false, source: "s" } }))).toBe(
      "a cause is set exactly when the turn did not complete",
    );
    expect(refusal(AiAgentResponseSchema, base({ status: "failed" }))).toBe("error is set exactly when the status is failed");
    expect(refusal(AiAgentResponseSchema, base({ exhaustedBy: "steps" }))).toBe("exhausted_by is set exactly when the status is exhausted");
    expect(refusal(AiAgentResponseSchema, base({ error: failure }))).toBe("error is set exactly when the status is failed");
    expect(refusal(AiAgentResponseSchema, base({ status: "canceled", answer: assistant("a1") }))).toBe(
      "only a completed response has an answer",
    );
    expect(refusal(AiAgentResponseSchema, base({ answer: user("u9") }))).toBe("the answer is an assistant message");
    expect(refusal(AiAgentResponseSchema, base({ status: "suspended" }))).toBe(
      "a suspension is set exactly when the status is suspended",
    );
    expect(refusal(AiAgentResponseSchema, base({ context: null }))).toBe("only a refused request ends without a context");
    expect(refusal(AiAgentResponseSchema, base({ endedAt: new Date(AT.getTime() - 1) }))).toBe(
      "a response cannot end before it was created",
    );
  });

  test("a refused request has no context", () => {
    const response = AiAgentResponseSchema.parse(base({ status: "failed", error: failure, context: null }));
    expect(response.context).toBeNull();
  });
});

describe("AiSuspension", () => {
  const suspension = (extra: object = {}): object => ({
    node: "approval",
    since: AT,
    turnId: "t1",
    startedAt: AT,
    turnStart: 0,
    userMessageId: "u1",
    spend: {},
    seq: 5,
    ...extra,
  });

  test("waits on something", () => {
    expect(refusal(AiSuspensionSchema, suspension())).toBe("a suspended turn waits on at least one thing");
  });
});

describe("AiAgentRequest", () => {
  test("defaults: streaming on, nothing given is null", () => {
    const request = AiAgentRequestSchema.parse({ turnId: "t1", input: "hello" });
    expect(request.stream).toBe(true);
    expect(request.previous).toBeNull();
    expect(request.tools).toBeNull();
    expect(request.metadata).toEqual({});
  });

  test("auto_approve is read, write or delete: an unclassified tool is never approved unasked", () => {
    expect(refusal(AiAgentRequestSchema, { turnId: "t", input: "x", autoApprove: "unknown" })).toBe(
      "auto_approve is READ, WRITE or DELETE: a tool nobody classified is never approved unasked",
    );
    expect(AiAgentRequestSchema.safeParse({ turnId: "t", input: "x", autoApprove: "write" }).success).toBe(true);
  });

  test("takes a message as input, and any well-formed context to continue from", () => {
    const request = AiAgentRequestSchema.parse({
      turnId: "t",
      input: user("u2"),
      context: contextOf([user("u1"), assistant("a1")], 2),
    });
    expect(request.context?.messages).toHaveLength(2);
    expect(AiAgentRequestSchema.safeParse({ turnId: "t", input: "x", context: { messages: [], settings: SETTINGS } }).success).toBe(false);
    expect(AiAgentRequestSchema.safeParse({ turnId: "", input: "x" }).success).toBe(false);
  });
});

describe("AiAgentConfig", () => {
  test("the flat forms go to their groups, and null is left out", () => {
    const config = AiAgentConfigSchema.parse({ temperature: 0.2, grant: ["lookup"], maxConcurrentTools: 2, topP: null });
    expect(config.generation?.text?.temperature).toBe(0.2);
    expect(config.tools).toEqual({ enabled: ["lookup"], maxConcurrent: 2 });
    expect(aiAgentConfigKnobs(config)).toEqual({ temperature: 0.2 });
  });

  test("a flat form and its group together are ambiguous", () => {
    expect(refusal(AiAgentConfigSchema, { temperature: 0.2, generation: {} })).toBe(
      "give the text knobs flat, or under `generation`, not both",
    );
    expect(refusal(AiAgentConfigSchema, { grant: ["a"], tools: {} })).toBe("give `grant` and `maxConcurrentTools`, or `tools`, not both");
  });

  test("a request overrides only what it sets, down through the groups", () => {
    const agent = AiAgentConfigSchema.parse({
      temperature: 0.2,
      budget: { maxSteps: 8, maxSeconds: 60 },
      approvals: { autoApprove: "write", approvalTimeout: 30 },
      operations: { model: "p:small", title: { budget: { max_tokens: 100 }, options: { guidance: "a" } } },
    });
    const request = AiAgentConfigSchema.parse({
      maxOutputTokens: 500,
      budget: { maxSteps: null },
      approvals: { autoApprove: "read" },
      operations: { title: { options: { guidance: "b" } } },
    });
    const merged = aiAgentConfigOverriddenBy(agent, request);
    expect(merged.generation?.text).toMatchObject({ temperature: 0.2, maxOutputTokens: 500 });
    expect(merged.budget).toEqual({ maxSteps: null, maxSeconds: 60 });
    expect(merged.approvals).toEqual({ autoApprove: "read", approvalTimeout: 30 });
    expect(merged.operations?.model).toBe("p:small");
    expect(merged.operations?.title).toEqual({ budget: { max_tokens: 100 }, options: { guidance: "b" } });
    expect(aiAgentConfigOverriddenBy(agent, null)).toBe(agent);
  });

  const narrowing: readonly (readonly [string, number | undefined, number | null, number | null])[] = [
    ["maxSteps", 8, 20, 8],
    ["maxSteps", 8, 3, 3],
    ["maxSteps", 8, null, 8],
    ["maxSteps", undefined, 50, 50],
    ["maxTotalTokens", undefined, 5000, 5000],
    ["maxSeconds", undefined, 600, 600],
    ["maxTotalTokens", 1000, 5000, 1000],
    ["maxSeconds", 60, 600, 60],
    ["maxCostUsd", 1, 5, 1],
    ["maxCostUsd", undefined, 5, 5],
    ["maxCostUsd", 1, null, 1],
    ["maxOperationTokens", 100, 900, 100],
    ["maxOperationTokens", undefined, 900, 900],
  ];
  test.each(narrowing)("a request's %s narrows the agent's %p: %p gives %p", (limit, agentValue, requestValue, expected) => {
    const agent = AiAgentConfigSchema.parse(agentValue === undefined ? {} : { budget: { [limit]: agentValue } });
    const request = AiAgentConfigSchema.parse({ budget: { [limit]: requestValue } });
    const budget: Record<string, unknown> = { ...aiAgentConfigNarrowedBy(agent, request).budget };
    expect(budget[limit]).toBe(expected);
  });

  test("auto_approve refuses unknown, and what is left out resolves to its default", () => {
    expect(refusal(AiAgentConfigSchema, { approvals: { autoApprove: "unknown" } })).toContain("READ, WRITE or DELETE");
    expect(resolveWaitSettings({ suspend: true })).toEqual({ suspend: true, deadlineSeconds: 86_400 });
    expect(resolveWaitSettings({ deadlineSeconds: null }).deadlineSeconds).toBeNull();
  });

  test("a bound is checked as it is set", () => {
    expect(AiAgentConfigSchema.safeParse({ tools: { maxConcurrent: 0 } }).success).toBe(false);
    expect(AiAgentConfigSchema.safeParse({ wait: { deadlineSeconds: 0 } }).success).toBe(false);
    expect(AiAgentConfigSchema.safeParse({ nonsense: 1 }).success).toBe(false);
  });
});

describe("the operations settings", () => {
  const ok = (value: unknown) => OperationsSettingsSchema.safeParse(value).success;

  test.each([
    ["nothing", {}],
    ["a default model and a chat chain", { model: "p:small", title: { enabled: true, executors: [{ endpoint: "chat", model: "inherit", request: { temperature: 0.1 } }] } }],
    ["an override of an operation", { memory: { operations: { recall: { options: { sources: "tenant" }, budget: { max_tokens: 500 } } } } }],
    ["an endpoint declared for later, on an operation that allows it", { memory: { operations: { recall: { executors: [{ endpoint: "rerank", model: "m", high: 0.8, low: 0.2 }] } } } }],
    ["a decision executor with a threshold and shadow", { permission: { executors: [{ endpoint: "decision", model: "m", min_confidence: 0.9, shadow: true }] } }],
  ])("accepts %s", (_name, value) => {
    expect(ok(value)).toBe(true);
  });

  test.each([
    ["an unknown aspect", { nope: {} }],
    ["an unknown option", { title: { options: { nope: 1 } } }],
    ["an option of another operation at the aspect", { memory: { options: { sources: "tenant" } } }],
    ["an unknown operation", { memory: { operations: { nope: {} } } }],
    ["an endpoint the operation does not allow", { summaries: { executors: [{ endpoint: "rerank", model: "m" }] } }],
    ["an endpoint one operation of the aspect does not allow, at the aspect", { memory: { executors: [{ endpoint: "rerank", model: "m" }] } }],
    ["an empty chain", { title: { executors: [] } }],
    ["a chat request with an unknown knob", { title: { executors: [{ endpoint: "chat", request: { nope: 1 } }] } }],
    ["a confidence over 1", { permission: { executors: [{ endpoint: "chat", min_confidence: 2 }] } }],
    ["a free options record", { title: { options: { anything: true } } }],
  ])("refuses %s", (_name, value) => {
    expect(ok(value)).toBe(false);
  });

  test("an operation reads the table defaults when nothing is set", () => {
    const recall = operationSettings(undefined, "memory.recall");
    expect([recall.enabled, recall.executors, recall.prompt, recall.budget]).toEqual([false, DEFAULT_EXECUTORS, undefined, undefined]);
    expect(recall.options).toEqual({ judge: true, sources: "session", candidates: 20, max_items: 8, max_tokens: 1500 });
    expect(operationSettings(undefined, "memory.resolve").enabled).toBe(true);
  });

  test("the aspect, then the operation override, then the defaults", () => {
    const settings = OperationsSettingsSchema.parse({
      memory: {
        enabled: true,
        options: { max_items: 50 },
        budget: { max_tokens: 900 },
        operations: { recall: { enabled: true, options: { max_items: 3 } }, resolve: { budget: { max_tokens: 100 } } },
      },
    });
    const extract = operationSettings(settings, "memory.extract");
    const recall = operationSettings(settings, "memory.recall");
    const resolve = operationSettings(settings, "memory.resolve");
    expect([extract.enabled, extract.options.max_items, extract.budget]).toEqual([true, 50, { max_tokens: 900 }]);
    expect([recall.enabled, recall.options.max_items, recall.budget]).toEqual([true, 3, { max_tokens: 900 }]);
    expect([resolve.enabled, resolve.budget]).toEqual([true, { max_tokens: 100 }]);
  });

  test("an aspect switched off switches off all its operations; one switched on does not enable the others", () => {
    expect([operationSettings({ memory: { enabled: false } }, "memory.extract").enabled, operationSettings({ memory: { enabled: false } }, "memory.resolve").enabled]).toEqual([false, false]);
    expect(operationSettings({ memory: { enabled: true } }, "memory.recall").enabled).toBe(false);
  });

  test("an executor on the inherit model runs on the operations model, else the agent's", () => {
    const inherit = DEFAULT_EXECUTORS[0]!;
    expect([executorModelFor({ model: "p:small" }, inherit, "p:main"), executorModelFor(undefined, inherit, "p:main")]).toEqual(["p:small", "p:main"]);
    expect(executorModelFor({ model: "p:small" }, { endpoint: "chat", model: "p:own" }, "p:main")).toBe("p:own");
  });

  test("a layer over another merges aspects field by field and replaces a chain whole", () => {
    const merged = aiAgentConfigOverriddenBy(
      AiAgentConfigSchema.parse({ operations: { title: { enabled: true, executors: [{ endpoint: "chat", model: "a" }] } } }),
      AiAgentConfigSchema.parse({ operations: { title: { executors: [{ endpoint: "chat", model: "b" }] } } }),
    );
    expect(merged.operations?.title).toMatchObject({ enabled: true, executors: [{ model: "b" }] });
  });
});

describe("AiContextCompacted: a stored checkpoint hides nothing until a record names it", () => {
  const checkpoint = { id: "cp1", content: "the earlier talk", throughTurnId: "t0", coveredMessageIds: ["u1", "a1"], kept: [{ id: "k1", text: "keep me" }] };
  const compacted = (fields: object) =>
    stepMessage([AiContextCompactedExtension.schema.parse({ node: "n", tokensBefore: 10, tokensAfter: 4, ...fields })], { id: "st" });
  const withCheckpoints = (messages: Parameters<typeof contextOf>[0]) =>
    AiAgentContextSchema.parse({ ...contextOf(messages, messages.length), availableSummaries: [checkpoint] });

  test("the record parses with its defaults", () => {
    const parsed = AiContextCompactedExtension.schema.parse({ node: "n", tokensBefore: 1, tokensAfter: 1 });
    expect(parsed).toMatchObject({ activeSummaryId: null, covers: [], shrunkToolUseIds: [], dedupedSkills: false });
  });

  test("a checkpoint in availableSummaries alone hides nothing", () => {
    const context = withCheckpoints([user("u1"), assistant("a1"), user("u2")]);
    expect(aiAgentContextSentMessages(context).map((m) => m.id)).toEqual(["u1", "a1", "u2"]);
    expect([...hiddenIds(context.messages)]).toEqual([]);
  });

  test("a record that names it hides what it covers and sends the checkpoint at the first covered message", () => {
    const context = withCheckpoints([user("u1"), assistant("a1"), user("u2"), compacted({ activeSummaryId: "cp1", covers: ["u1", "a1"] })]);
    const sent = aiAgentContextSentMessages(context);
    expect(sent.map((m) => m.id)).toEqual(["cp1", "u2"]);
    expect(aiMessageText(sent[0] as never)).toContain("the earlier talk");
    expect(aiMessageText(sent[0] as never)).toContain("keep me");
    expect([...hiddenIds(context.messages)]).toEqual(["u1", "a1"]);
  });

  test("a record that names a checkpoint the context lacks sends no summary", () => {
    const context = withCheckpoints([user("u1"), assistant("a1"), user("u2"), compacted({ activeSummaryId: "other", covers: ["a1"] })]);
    expect(aiAgentContextSentMessages(context).map((m) => m.id)).toEqual(["u1", "u2"]);
  });

  test("the estimate drops the provider's count after a compaction", () => {
    const generated = stepMessage([AiGeneratedExtension.schema.parse({ stopReason: "end_turn", usage: usage(1000, 0), model: "p:m" })], { id: "g" });
    const context = withCheckpoints([user("u1", "x".repeat(40)), generated, compacted({ shrunkToolUseIds: [] })]);
    expect(aiAgentContextEstimatedTokens(context)).toBeLessThan(1000);
  });
});
