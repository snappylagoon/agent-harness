import { describe, expect, test } from "bun:test";

import { AiCallErrorKind } from "@agent-harness/core/Errors";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { aiCallError } from "@agent-harness/core/generation/index";
import { ENDPOINT_KINDS, OPERATIONS } from "@agent-harness/core/operations/Names";
import { OperationAttemptStatus, OperationDecidedBy, OperationRunStatus, OperationSkipReason } from "@agent-harness/core/operations/Run";
import { Approval } from "@agent-harness/agent/default/nodes/Approval";
import { ASK } from "@agent-harness/agent/default/nodes/Ask";
import { CLOSE } from "@agent-harness/agent/default/nodes/Close";
import { GENERATE } from "@agent-harness/agent/default/nodes/Generate";
import { RUN_TOOLS } from "@agent-harness/agent/default/nodes/RunTools";
import { hasToolCalls } from "@agent-harness/agent/engine/Conditions";
import { AiGraph } from "@agent-harness/agent/engine/Graph";
import { END } from "@agent-harness/agent/engine/Route";
import { to } from "@agent-harness/agent/engine/Transition";
import type { ExecutorAnswer, ExecutorCall, IOperationExecutor } from "@agent-harness/agent/operations/Executor";
import { AiAgentContextSchema } from "@agent-harness/agent/records/Context";
import type { OperationsSettings } from "@agent-harness/agent/records/Settings";
import { aiToolCompleted } from "@agent-harness/agent/tools/Contract";
import { AiPermissionSettingsSchema } from "@agent-harness/agent/tools/Permissions";
import { FakeRuntime, runDefault } from "./DefaultSupport";
import { AT, SETTINGS, ScriptedGenerator, answer, eventsOf, toolCall, user } from "./EngineSupport";

const PERMISSION = OPERATIONS["permission.check"].id;
const { Chat, Decision } = ENDPOINT_KINDS;
const caller = { id: "ana", name: null, kind: "user" as const };

type Reply = ExecutorAnswer<unknown> | "error" | "timeout";

/** A decision model that answers what it is told and keeps the calls it was given. */
function decider(reply: Reply): IOperationExecutor<never, unknown> & { readonly calls: ExecutorCall<never>[] } {
  const calls: ExecutorCall<never>[] = [];
  return {
    calls,
    async run(call) {
      calls.push(call);
      if (reply === "error") {
        return aiCallError({ kind: AiCallErrorKind.Transport, code: AiErrorCode.Failed, message: "down", retryable: false });
      }
      if (reply === "timeout") {
        return aiCallError({ kind: AiCallErrorKind.Transport, code: AiErrorCode.Timeout, message: "too slow", retryable: false });
      }
      return reply;
    },
  };
}

const allow = (confidence: number | null = 0.99): ExecutorAnswer<unknown> => ({ value: { yes: true, reason: "safe shape" }, confidence });

/** The chain of the permission check: the entries, in order. */
const chain = (...entries: Record<string, unknown>[]): OperationsSettings => ({ permission: { executors: entries } }) as unknown as OperationsSettings;
const decisionEntry = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({ endpoint: Decision, model: "decider", ...extra });
const chatEntry: Record<string, unknown> = { endpoint: Chat, model: "inherit" };

/** A run in `auto` mode, with the check wired to `executors`, whose person says yes to anything they are asked. */
async function checked(options: { operations: OperationsSettings; executor: IOperationExecutor<never, unknown>; generator?: ScriptedGenerator; spent?: boolean }) {
  const runtime = new FakeRuntime(() => aiToolCompleted("saved"));
  const generator = options.generator ?? new ScriptedGenerator(toolCall("save"), answer("Done."));
  const asked: string[] = [];
  const approval = new Approval(null, { executors: { [Decision]: options.executor } });
  const graph = new AiGraph("test.permission", {
    entry: GENERATE,
    closer: CLOSE,
    nodes: [
      GENERATE.transitions(to(approval, { when: hasToolCalls(), label: "tools" }), to(END.completed)),
      approval.transitions(to(ASK)),
      ASK.transitions(to(RUN_TOOLS)),
      RUN_TOOLS.transitions(to(GENERATE)),
    ],
  });
  const spend = options.spent === true ? { operations: { inputTokens: 50, outputTokens: 0 } } : undefined;
  const settings = { ...SETTINGS, operations: options.operations };
  const context = AiAgentContextSchema.parse({
    messages: [user("m-1", "Go.")],
    settings,
    budget: { maxOperationTokens: 10 },
    turn: { messages: [user("m-1", "Go.")], settings, turnId: "t1", startedAt: AT, ...(spend === undefined ? {} : { spend }) },
  });
  const ran = await runDefault(
    runtime,
    generator,
    {
      permissions: AiPermissionSettingsSchema.parse({ mode: "auto" }),
      approver: (async (ask: { id: string }) => {
        asked.push(ask.id);
        return true;
      }) as never,
      caller,
    },
    true,
    { context: { ...context, tools: [] } as never, graph },
  );
  return { ...ran, asked, runtime, generator };
}

/** What decided the one call: the automatic approvals and the person's. */
const decidedBy = (events: Parameters<typeof eventsOf>[0]): [string, boolean][] =>
  eventsOf(events, "tool.approval_accepted").map((event) => [event.decidedBy, event.automatic ?? false]);

describe("the permission check never allows without a decision", () => {
  const cases: { name: string; reply: Reply; entry?: Record<string, unknown> }[] = [
    { name: "an error", reply: "error" },
    { name: "a timeout", reply: "timeout" },
    { name: "an unknown label", reply: { value: { label: "maybe" }, confidence: 0.99 } },
    { name: "an abstention", reply: { value: { yes: false, reason: "unsure" }, confidence: 0.99 } },
    { name: "a confidence below the entry's floor", reply: allow(0.5), entry: { min_confidence: 0.9 } },
    { name: "a yes with no confidence from a decision model", reply: allow(null) },
    { name: "a yes under the confidence a decision model must reach", reply: allow(0.5) },
  ];

  test.each(cases)("$name: the person is asked, never an automatic approval", async (row) => {
    const executor = decider(row.reply);
    const { asked, runtime, events } = await checked({ operations: chain(decisionEntry(row.entry)), executor });
    expect(executor.calls).toHaveLength(1);
    expect(asked).toHaveLength(1);
    expect(decidedBy(events)).toEqual([["ana", false]]);
    expect(runtime.invoked).toEqual(["save"]);
    expect(eventsOf(events, "tool.approval_denied")).toEqual([]);
  });

  test("a call the chain failed to decide is a run that escalated, reported as operation.failed", async () => {
    const { events } = await checked({ operations: chain(decisionEntry()), executor: decider("error") });
    const [failed] = eventsOf(events, "operation.failed");
    expect(eventsOf(events, "operation.failed")).toHaveLength(1);
    expect(failed?.run).toMatchObject({ operation: PERMISSION, status: OperationRunStatus.Escalated, decidedBy: OperationDecidedBy.Person });
    expect(failed?.attempts.map((one) => [one.endpoint, one.status])).toEqual([[Decision, OperationAttemptStatus.Failed]]);
    expect(failed?.error?.code).toBe(AiErrorCode.Failed);
    expect(eventsOf(events, "operation.completed")).toEqual([]);
  });

  test("a shadow entry runs and is recorded, and never decides", async () => {
    const executor = decider(allow(1));
    const { asked, events } = await checked({ operations: chain(decisionEntry({ shadow: true })), executor });
    expect(executor.calls).toHaveLength(1);
    expect(asked).toHaveLength(1);
    expect(decidedBy(events)).toEqual([["ana", false]]);
    const [failed] = eventsOf(events, "operation.failed");
    expect(failed?.attempts.map((one) => one.status)).toEqual([OperationAttemptStatus.Shadow]);
  });

  test("a spent allowance makes no LLM call: skipped as budget_spent, and the person is asked", async () => {
    const generator = new ScriptedGenerator(toolCall("save"), answer("Done."));
    const { asked, events } = await checked({ operations: chain(chatEntry), executor: decider("error"), generator, spent: true });
    // the model's own two calls; none for the check
    expect(generator.calls).toBe(2);
    expect(asked).toHaveLength(1);
    expect(decidedBy(events)).toEqual([["ana", false]]);
    expect(eventsOf(events, "operation.skipped").map((event) => [event.run.operation, event.run.skipReason])).toEqual([[PERMISSION, OperationSkipReason.BudgetSpent]]);
  });
});

describe("a decision that stands", () => {
  test("a text model's yes still allows, recorded automatic and by its address", async () => {
    const generator = new ScriptedGenerator(toolCall("save"), answer(JSON.stringify({ answer: "yes", reason: "it is what was asked" })), answer("Done."));
    const { asked, runtime, events } = await checked({ operations: chain(chatEntry), executor: decider("error"), generator });
    expect(asked).toEqual([]);
    expect(runtime.invoked).toEqual(["save"]);
    expect(decidedBy(events)).toEqual([["auto:test:m", true]]);
    const [done] = eventsOf(events, "operation.completed");
    expect(done?.run).toMatchObject({ operation: PERMISSION, status: OperationRunStatus.Ok });
  });

  test("a decision model's confident yes allows, and the allowance for the LLM leg does not stop it", async () => {
    const executor = decider(allow(0.99));
    const generator = new ScriptedGenerator(toolCall("save"), answer("Done."));
    const { asked, events } = await checked({ operations: chain(decisionEntry(), chatEntry), executor, generator, spent: true });
    expect(asked).toEqual([]);
    expect(decidedBy(events)).toEqual([["auto:decider", true]]);
    // the model's own two calls only: the check was the decision model's
    expect(generator.calls).toBe(2);
  });

  test("a no from a text model asks the person", async () => {
    const generator = new ScriptedGenerator(toolCall("save"), answer(JSON.stringify({ answer: "no", reason: "unsure" })), answer("Done."));
    const { asked, events } = await checked({ operations: chain(chatEntry), executor: decider("error"), generator });
    expect(asked).toHaveLength(1);
    expect(decidedBy(events)).toEqual([["ana", false]]);
  });
});
