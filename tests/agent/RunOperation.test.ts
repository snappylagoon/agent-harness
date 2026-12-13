import { describe, expect, test } from "bun:test";

import { ENDPOINT_KINDS, OPERATIONS } from "@agent-harness/core/operations/Names";
import {
  OperationAttemptStatus,
  OperationDecidedBy,
  OperationEventKind,
  OperationRunStatus,
  OperationSkipReason,
  OperationTrigger,
} from "@agent-harness/core/operations/Run";
import { AiCallErrorKind } from "@agent-harness/core/Errors";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { aiCallError } from "@agent-harness/core/generation/index";
import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import type { ExecutorAnswer, ExecutorCall, IOperationExecutor } from "@agent-harness/agent/operations/Executor";
import { boundedHistory, historyBlock } from "@agent-harness/agent/operations/History";
import type { HistoryItem } from "@agent-harness/agent/operations/History";
import { runOperation, settingsDigestOf } from "@agent-harness/agent/operations/RunOperation";
import type { OperationContext, OperationDefinition } from "@agent-harness/agent/operations/RunOperation";
import type { OperationRunEvent } from "@agent-harness/agent/operations/Emit";
import type { ExecutorSettings, OperationsSettings } from "@agent-harness/agent/records/Settings";

const DECIDE = OPERATIONS["decisions.decide"].id;
const { Chat, Decision } = ENDPOINT_KINDS;

type Answer = ExecutorAnswer<string> | "error" | "hang" | "throw";

/** A scripted executor: it answers the next scripted answer on each call, and keeps the calls it was given. */
function fake(...script: Answer[]): IOperationExecutor<string, string> & { readonly calls: ExecutorCall<string>[] } {
  const calls: ExecutorCall<string>[] = [];
  return {
    calls,
    async run(call) {
      calls.push(call);
      const next = script[Math.min(calls.length - 1, script.length - 1)] as Answer;
      if (next === "hang") {
        return new Promise<never>(() => undefined);
      }
      if (next === "throw") {
        throw new Error("boom");
      }
      if (next === "error") {
        return aiCallError({ kind: AiCallErrorKind.Transport, code: AiErrorCode.Failed, message: "down", retryable: false });
      }
      return next;
    },
  };
}

const answered = (value: string, extra: Partial<ExecutorAnswer<string>> = {}): ExecutorAnswer<string> => ({
  value,
  usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, units: [] },
  ...extra,
});

const chain = (...entries: ExecutorSettings[]): OperationsSettings => ({ decisions: { executors: entries } });
const entry = (endpoint: typeof Chat | typeof Decision, extra: Record<string, unknown> = {}): ExecutorSettings =>
  (endpoint === Chat ? { endpoint, model: "inherit", ...extra } : { endpoint, model: "decider", ...extra }) as ExecutorSettings;

const definition: OperationDefinition<string, string> = { id: DECIDE, accepts: (value) => ["yes", "no"].includes(value) };

function setup(overrides: Partial<OperationContext> = {}) {
  const events: OperationRunEvent[] = [];
  const context: OperationContext = {
    tenant: "t",
    sessionId: "s1",
    timelineId: "tl1",
    turnId: "turn1",
    trigger: OperationTrigger.Turn,
    node: "test",
    operations: undefined,
    main: "main:model",
    executors: {},
    emit: async (event) => {
      events.push(event);
    },
    ...overrides,
  };
  return { events, context };
}

describe("runOperation: skips", () => {
  const cases: { name: string; operations?: OperationsSettings; def?: Partial<OperationDefinition<string, string>>; executors: boolean; cap?: number; reason: OperationSkipReason }[] = [
    { name: "disabled", operations: { decisions: { enabled: false } }, executors: true, reason: OperationSkipReason.Disabled },
    { name: "the operation's own rule", def: { skip: () => OperationSkipReason.NotNeeded }, executors: true, reason: OperationSkipReason.NotNeeded },
    { name: "no executor wired", executors: false, reason: OperationSkipReason.NoExecutor },
    { name: "budget spent, chat only", cap: 100, executors: true, reason: OperationSkipReason.BudgetSpent },
  ];
  test.each(cases)("$name: a skipped run, one operation.skipped, no attempt", async (c) => {
    const chat = fake(answered("yes"));
    const { events, context } = setup({
      operations: c.operations,
      executors: c.executors ? { [Chat]: chat } : {},
      sideBudget: c.cap === undefined ? undefined : { cap: c.cap, spent: () => 100 },
    });
    const out = await runOperation({ ...definition, ...c.def }, "go", context);
    expect(out.run.status).toBe(OperationRunStatus.Skipped);
    expect(out.run.skipReason).toBe(c.reason);
    expect(out.attempts).toEqual([]);
    expect(out.value).toBeUndefined();
    expect(chat.calls).toHaveLength(0);
    expect(events.map((e) => e.kind)).toEqual([OperationEventKind.Skipped]);
  });
});

describe("runOperation: failure policy", () => {
  test.each([
    { required: false, propagate: false },
    { required: true, propagate: true },
  ])("a failing chat leg, required=$required: a failed run and operation.failed, propagate=$propagate", async ({ required, propagate }) => {
    const { events, context } = setup({ executors: { [Chat]: fake("error") } });
    const out = await runOperation({ ...definition, required }, "go", context);
    expect(out.run.status).toBe(OperationRunStatus.Failed);
    expect(out.propagate).toBe(propagate);
    expect(out.error?.code).toBe(AiErrorCode.Failed);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: OperationEventKind.Failed, required, error: { code: AiErrorCode.Failed } });
  });

  test("an executor that throws is a failed attempt, not an exception", async () => {
    const { context } = setup({ executors: { [Chat]: fake("throw") } });
    const out = await runOperation(definition, "go", context);
    expect(out.run.status).toBe(OperationRunStatus.Failed);
    expect(out.attempts[0]?.errorType).toBe(AiErrorCode.Failed);
  });

  test("a chain that decides nothing goes to a person when the operation escalates", async () => {
    const { events, context } = setup({
      operations: chain(entry(Decision, { min_confidence: 0.9 })),
      executors: { [Decision]: fake(answered("yes", { confidence: 0.2 })) },
    });
    const out = await runOperation({ ...definition, escalates: true }, "go", context);
    expect(out.run.status).toBe(OperationRunStatus.Escalated);
    expect(out.run.decidedBy).toBe(OperationDecidedBy.Person);
    expect(out.value).toBeUndefined();
    expect(events[0]?.kind).toBe(OperationEventKind.Failed);
  });
});

describe("runOperation: the budget cap is the LLM leg's alone", () => {
  test("a spent cap skips the chat entry and still runs the decision model", async () => {
    const decider = fake(answered("no", { confidence: 0.95 }));
    const chat = fake(answered("yes"));
    const { context } = setup({
      operations: chain(entry(Decision), entry(Chat)),
      executors: { [Decision]: decider, [Chat]: chat },
      sideBudget: { cap: 50, spent: () => 50 },
    });
    const out = await runOperation(definition, "go", context);
    expect(out.value).toBe("no");
    expect(decider.calls).toHaveLength(1);
    expect(chat.calls).toHaveLength(0);
  });

  test("a decision model that hands over finds the chat entry bypassed: a failed run, not a skip", async () => {
    const { context } = setup({
      operations: chain(entry(Decision, { min_confidence: 0.9 }), entry(Chat)),
      executors: { [Decision]: fake(answered("no", { confidence: 0.1 })), [Chat]: fake(answered("yes")) },
      sideBudget: { cap: 1, spent: () => 5 },
    });
    const out = await runOperation(definition, "go", context);
    expect(out.run.status).toBe(OperationRunStatus.Failed);
    expect(out.attempts.map((a) => a.endpoint)).toEqual([Decision]);
  });

  test("the chat leg's own tokens count against the operation's cap", async () => {
    const chat = fake(answered("maybe"), answered("yes"));
    const { context } = setup({
      operations: { decisions: { budget: { max_tokens: 10 }, executors: [entry(Chat), entry(Chat)] } },
      executors: { [Chat]: chat },
    });
    const out = await runOperation(definition, "go", context);
    // the first call used 15 tokens and answered an unknown label; the cap is then spent, so the second entry never runs
    expect(chat.calls).toHaveLength(1);
    expect(out.run.status).toBe(OperationRunStatus.Failed);
  });
});

describe("runOperation: the chain", () => {
  const cases: { name: string; first: Answer; status: OperationAttemptStatus; errorType: string | null; timeoutMs?: number }[] = [
    { name: "an error", first: "error", status: OperationAttemptStatus.Failed, errorType: AiErrorCode.Failed },
    { name: "a timeout", first: "hang", status: OperationAttemptStatus.Failed, errorType: AiErrorCode.Timeout, timeoutMs: 20 },
    { name: "low confidence", first: answered("yes", { confidence: 0.3 }), status: OperationAttemptStatus.LowConfidence, errorType: null },
    { name: "a missing confidence under a floor", first: answered("yes"), status: OperationAttemptStatus.LowConfidence, errorType: null },
    { name: "an unknown label", first: answered("perhaps", { confidence: 0.99 }), status: OperationAttemptStatus.Failed, errorType: "unknown_label" },
    { name: "a confidence above 1", first: answered("yes", { confidence: 1.5 }), status: OperationAttemptStatus.Failed, errorType: "invalid_confidence" },
    { name: "a confidence of NaN", first: answered("yes", { confidence: Number.NaN }), status: OperationAttemptStatus.Failed, errorType: "invalid_confidence" },
  ];
  test.each(cases)("$name hands over to the next executor", async (c) => {
    const second = fake(answered("no"));
    const { events, context } = setup({
      operations: chain(entry(Decision, { min_confidence: 0.8 }), entry(Chat)),
      executors: { [Decision]: fake(c.first), [Chat]: second },
      timeoutMs: c.timeoutMs,
    });
    const out = await runOperation(definition, "go", context);
    expect(out.value).toBe("no");
    expect(out.run.status).toBe(OperationRunStatus.Ok);
    expect(out.attempts.map((a) => [a.n, a.endpoint, a.status])).toEqual([
      [1, Decision, c.status],
      [2, Chat, OperationAttemptStatus.Ok],
    ]);
    expect(out.attempts[0]?.errorType).toBe(c.errorType);
    expect(events).toHaveLength(1);
  });

  test("a confident answer at the floor decides and the rest of the chain does not run", async () => {
    const second = fake(answered("no"));
    const { context } = setup({
      operations: chain(entry(Decision, { min_confidence: 0.8 }), entry(Chat)),
      executors: { [Decision]: fake(answered("yes", { confidence: 0.8 })), [Chat]: second },
    });
    const out = await runOperation(definition, "go", context);
    expect(out.value).toBe("yes");
    expect(out.attempts).toHaveLength(1);
    expect(second.calls).toHaveLength(0);
  });

  test("a shadow entry runs and is recorded but never decides, even when confident", async () => {
    const shadow = fake(answered("no", { confidence: 0.99 }));
    const { context } = setup({
      operations: chain(entry(Decision, { shadow: true }), entry(Chat)),
      executors: { [Decision]: shadow, [Chat]: fake(answered("yes")) },
    });
    const out = await runOperation(definition, "go", context);
    expect(out.value).toBe("yes");
    expect(shadow.calls).toHaveLength(1);
    // appended after the live attempts
    expect(out.attempts.map((a) => [a.n, a.endpoint, a.status])).toEqual([
      [1, Chat, OperationAttemptStatus.Ok],
      [2, Decision, OperationAttemptStatus.Shadow],
    ]);
    expect(out.attempts[1]).toMatchObject({ shadow: true, confidence: 0.99 });
  });

  test("a chain of shadow entries alone decides nothing", async () => {
    const { context } = setup({
      operations: chain(entry(Decision, { shadow: true })),
      executors: { [Decision]: fake(answered("yes", { confidence: 1 })) },
    });
    const out = await runOperation(definition, "go", context);
    expect(out.value).toBeUndefined();
    expect(out.run.status).toBe(OperationRunStatus.Failed);
  });

  test("an entry whose endpoint has no executor is passed over", async () => {
    const chat = fake(answered("yes"));
    const { context } = setup({ operations: chain(entry(Decision), entry(Chat)), executors: { [Chat]: chat } });
    const out = await runOperation(definition, "go", context);
    expect(out.value).toBe("yes");
    expect(out.attempts.map((a) => a.endpoint)).toEqual([Chat]);
  });
});

describe("runOperation: the record", () => {
  test("one run, N attempts, one event, with the usage of each attempt and the settings digest", async () => {
    const { events, context } = setup({
      operations: chain(entry(Decision, { min_confidence: 0.8 }), entry(Chat)),
      executors: { [Decision]: fake(answered("yes", { confidence: 0.1, cost: 0.002 })), [Chat]: fake(answered("no", { provider: "p", generationId: "g1" })) },
      newId: () => "run_fixed",
    });
    const out = await runOperation(definition, "go", context);
    expect(out.run).toMatchObject({
      id: "run_fixed",
      operation: DECIDE,
      aspect: OPERATIONS[DECIDE].aspect,
      sessionId: "s1",
      timelineId: "tl1",
      turnId: "turn1",
      trigger: OperationTrigger.Turn,
      status: OperationRunStatus.Ok,
      result: "no",
      decidedBy: OperationDecidedBy.Executor,
    });
    expect(out.run.finishedAt).toBeInstanceOf(Date);
    expect(out.attempts[0]?.usage).toMatchObject({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: 0.002 });
    expect(out.attempts[1]).toMatchObject({ provider: "p", generationId: "g1", model: "main:model" });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: OperationEventKind.Completed, run: out.run, attempts: out.attempts, node: "test" });
    expect(events[0]?.kind).not.toBe(AiAgentEventKind.OperationFailed);
  });

  test("the settings digest follows the chain and the prompt, and the input digest the input", async () => {
    const prompt = { id: OPERATIONS[DECIDE].promptId, text: undefined, guidance: undefined, version: "" };
    const one = settingsDigestOf([entry(Chat)], prompt);
    expect(settingsDigestOf([entry(Chat)], prompt)).toBe(one);
    expect(settingsDigestOf([entry(Chat), entry(Decision)], prompt)).not.toBe(one);
    expect(settingsDigestOf([entry(Chat)], { ...prompt, version: "2" })).not.toBe(one);
    const { context } = setup({ executors: { [Chat]: fake(answered("yes")) } });
    const a = await runOperation(definition, "one", context);
    const b = await runOperation(definition, "two", context);
    expect(a.run.inputDigest).not.toBe(b.run.inputDigest);
    expect(a.run.settingsDigest).toBe(b.run.settingsDigest);
  });

  test("a guidance-only prompt setting reaches the executor as guidance", async () => {
    const chat = fake(answered("yes"));
    const { context } = setup({ operations: { decisions: { prompt: { guidance: "be strict" } } }, executors: { [Chat]: chat } });
    await runOperation(definition, "go", context);
    expect(chat.calls[0]?.prompt).toMatchObject({ id: OPERATIONS[DECIDE].promptId, text: undefined, guidance: "be strict" });
  });
});

describe("runOperation: history", () => {
  const items: HistoryItem[] = Array.from({ length: 30 }, (_, i) => ({ kind: "title", text: `title ${i} ${"x".repeat(400)}` }));

  test("the reader's items reach the executor bounded, and nothing is read without a reader", async () => {
    const chat = fake(answered("yes"));
    let asked: unknown = null;
    const { context } = setup({
      executors: { [Chat]: chat },
      history: {
        async recent(query) {
          asked = query;
          return items;
        },
      },
      historyBounds: { maxItems: 5, maxItemChars: 50, maxTotalChars: 200 },
    });
    await runOperation(definition, "go", context);
    const given = chat.calls[0]?.history ?? [];
    expect(asked).toMatchObject({ operation: DECIDE, sessionId: "s1", limit: 5 });
    expect(given).toHaveLength(4);
    expect(given.every((item) => item.text.length <= 50)).toBe(true);
    const bare = fake(answered("yes"));
    await runOperation(definition, "go", setup({ executors: { [Chat]: bare } }).context);
    expect(bare.calls[0]?.history).toEqual([]);
  });

  test("boundedHistory keeps the newest first and historyBlock is empty without items", () => {
    expect(boundedHistory(items, { maxItems: 2, maxItemChars: 10, maxTotalChars: 1000 }).map((item) => item.text)).toEqual(["title 0 xx", "title 1 xx"]);
    expect(historyBlock([])).toBe("");
    expect(historyBlock([{ kind: "fact", text: "a" }])).toContain("<history>");
  });
});

describe("runOperation: every failure mode of a decision model escalates a permission-style check", () => {
  const stale = { id: "cal1", expires_at: "2020-01-01T00:00:00Z" };
  const cases: { name: string; first: Answer; extra?: Record<string, unknown>; timeoutMs?: number; status: OperationAttemptStatus }[] = [
    { name: "an error", first: "error", status: OperationAttemptStatus.Failed },
    { name: "a timeout", first: "hang", timeoutMs: 20, status: OperationAttemptStatus.Failed },
    { name: "a confidence out of range", first: answered("yes", { confidence: 2 }), status: OperationAttemptStatus.Failed },
    { name: "a null confidence, with no floor", first: answered("yes", { confidence: null }), status: OperationAttemptStatus.LowConfidence },
    { name: "an absent confidence, with no floor", first: answered("yes"), status: OperationAttemptStatus.LowConfidence },
    { name: "an unknown label", first: answered("allow", { confidence: 1 }), status: OperationAttemptStatus.Failed },
    { name: "a confidence below the floor", first: answered("yes", { confidence: 0.5 }), extra: { min_confidence: 0.9 }, status: OperationAttemptStatus.LowConfidence },
    { name: "a stale calibration", first: answered("yes", { confidence: 1 }), extra: { calibration: stale }, status: OperationAttemptStatus.StaleCalibration },
  ];
  test.each(cases)("$name: no decision, escalated, never allowed", async (c) => {
    const decider = fake(c.first);
    const { context } = setup({
      operations: chain(entry(Decision, c.extra)),
      executors: { [Decision]: decider },
      timeoutMs: c.timeoutMs,
      now: () => new Date("2026-01-01T00:00:00Z"),
    });
    const out = await runOperation({ ...definition, escalates: true }, "go", context);
    expect(out.run.status).toBe(OperationRunStatus.Escalated);
    expect(out.value).toBeUndefined();
    expect(out.attempts[0]?.status).toBe(c.status);
  });

  test("a stale calibration is not called and the next executor decides", async () => {
    const decider = fake(answered("yes", { confidence: 1 }));
    const { context } = setup({
      operations: chain(entry(Decision, { calibration: { id: "cal1", calibrated_at: "2026-01-01T00:00:00Z", max_age_days: 7 } }), entry(Chat)),
      executors: { [Decision]: decider, [Chat]: fake(answered("no")) },
      now: () => new Date("2026-02-01T00:00:00Z"),
    });
    const out = await runOperation(definition, "go", context);
    expect(decider.calls).toHaveLength(0);
    expect(out.value).toBe("no");
    expect(out.attempts[0]).toMatchObject({ status: OperationAttemptStatus.StaleCalibration, calibration: "cal1" });
  });

  test("a chat answer without a confidence still decides", async () => {
    const { context } = setup({ executors: { [Chat]: fake(answered("yes")) } });
    expect((await runOperation(definition, "go", context)).value).toBe("yes");
  });
});

describe("runOperation: shadow isolation", () => {
  const live = answered("no");
  test.each<{ name: string; shadow: Answer }>([
    { name: "a shadow that says yes", shadow: answered("yes", { confidence: 1 }) },
    { name: "a shadow that throws", shadow: "throw" },
    { name: "a shadow that errors", shadow: "error" },
  ])("$name never decides and never changes the live result", async (c) => {
    const { context } = setup({
      operations: chain(entry(Decision, { shadow: true }), entry(Chat)),
      executors: { [Decision]: fake(c.shadow), [Chat]: fake(live) },
    });
    const out = await runOperation(definition, "go", context);
    expect(out.value).toBe("no");
    expect(out.attempts.filter((a) => a.shadow)).toHaveLength(1);
  });

  test("a shadow that is the only entry and says yes decides nothing", async () => {
    const { context } = setup({
      operations: chain(entry(Decision, { shadow: true })),
      executors: { [Decision]: fake(answered("yes", { confidence: 1 })) },
    });
    const out = await runOperation({ ...definition, escalates: true }, "go", context);
    expect(out.value).toBeUndefined();
    expect(out.run.status).toBe(OperationRunStatus.Escalated);
    expect(out.attempts[0]?.status).toBe(OperationAttemptStatus.Shadow);
  });

  test("a hanging shadow does not stall the live result and is recorded as a timeout", async () => {
    const { context } = setup({
      operations: chain(entry(Decision, { shadow: true }), entry(Chat)),
      executors: { [Decision]: fake("hang"), [Chat]: fake(live) },
      shadowTimeoutMs: 5000,
    });
    const started = Date.now();
    const out = await runOperation(definition, "go", context);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(out.value).toBe("no");
    expect(out.attempts[1]).toMatchObject({ shadow: true, status: OperationAttemptStatus.Failed, errorType: AiErrorCode.Timeout });
  });

  test("a shadow's tokens are not counted against the budget", async () => {
    const chat = fake(answered("maybe"), answered("yes"));
    const { context } = setup({
      operations: { decisions: { budget: { max_tokens: 20 }, executors: [entry(Decision, { shadow: true }), entry(Chat), entry(Chat)] } },
      executors: { [Decision]: fake(answered("yes", { confidence: 1 })), [Chat]: chat },
    });
    const out = await runOperation(definition, "go", context);
    // the chat leg's first call used 15 tokens; with the shadow's 15 counted the second call would be refused
    expect(out.value).toBe("yes");
    expect(chat.calls).toHaveLength(2);
  });
});

describe("runOperation: features and calibration are recorded", () => {
  test("features pass through the scrubber and are bounded; the calibration id is kept", async () => {
    const { context } = setup({
      operations: chain(entry(Decision, { calibration: { id: "cal9" } })),
      executors: { [Decision]: fake(answered("yes", { confidence: 0.9, features: { question: "secret x", long: "y".repeat(900) } })) },
      redact: (text) => text.replace("secret", "[redacted]"),
    });
    const out = await runOperation(definition, "go", context);
    const features = out.attempts[0]?.features as { question: string; long: string };
    expect(features.question).toBe("[redacted] x");
    expect(features.long).toHaveLength(500);
    expect(out.attempts[0]?.calibration).toBe("cal9");
  });

  test("a retention of 0 keeps no features", async () => {
    const { context } = setup({
      operations: chain(entry(Decision)),
      executors: { [Decision]: fake(answered("yes", { confidence: 0.9, features: { a: 1 } })) },
      featuresRetentionDays: 0,
    });
    expect((await runOperation(definition, "go", context)).attempts[0]?.features).toBeNull();
  });
});

describe("runOperation: a handover narrows what the next executor is given", () => {
  test("the next executor gets the handover input and its value is merged with the first's", async () => {
    const first: IOperationExecutor<string, string> = {
      async run() {
        return answered("yes", { confidence: 0.4, handover: { input: "band", merge: (value: string) => `${value}+picked` } });
      },
    };
    const chat = fake(answered("no"));
    const { context } = setup({
      operations: chain(entry(Decision, { min_confidence: 0.9 }), entry(Chat)),
      executors: { [Decision]: first, [Chat]: chat },
    });
    const out = await runOperation({ ...definition, accepts: () => true }, "all", context);
    expect(chat.calls[0]?.input).toBe("band");
    expect(out.value).toBe("no+picked");
  });
});
