import { describe, expect, test } from "bun:test";

import { aiGraphStep } from "@agent-harness/agent/engine/Step";
import type { AiGraphStep } from "@agent-harness/agent/engine/Step";
import { AiEmitter } from "@agent-harness/agent/events/Emitter";
import type { AiAgentEvent } from "@agent-harness/agent/events/Kinds";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { AiAgentDefaultsSchema, AiAgentRequestSchema } from "@agent-harness/agent/Request";
import type { AiAgentDefaults, AiAgentRequest } from "@agent-harness/agent/Request";
import { conversationOf, end, isAiRefused, start } from "@agent-harness/agent/Turn";
import type { AiRefused } from "@agent-harness/agent/Turn";
import { AiResolvedTextSettingsSchema } from "@agent-harness/core/generation/index";
import { AiCallErrorKind } from "@agent-harness/core/Errors";
import { aiCallError } from "@agent-harness/core/generation/index";
import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import { ManualClock } from "@agent-harness/core/Clock";
import { countingIds } from "@agent-harness/core/Ids";
import { LocalRuntime } from "@agent-harness/agent/tools/Local";
import { AT, SETTINGS, answering, asking, assistant, user } from "./support";
import { USER, runtimeWithRuns } from "./harnessSupport";

type Options = {
  readonly events?: AiAgentEvent[];
  readonly runtime?: LocalRuntime | null;
  readonly approver?: GraphStepApprover;
  readonly agentId?: string;
  readonly settingsError?: boolean;
  readonly idPrefix?: string;
};
type GraphStepApprover = AiGraphStep["approver"];

function stepFor(options: Options = {}): AiGraphStep {
  const clock = new ManualClock(AT);
  const events = options.events ?? [];
  const generator = {
    textSettings: async (address: string) =>
      options.settingsError === true
        ? aiCallError({ kind: AiCallErrorKind.Request, code: "unknown_model", message: `no ${address}`, retryable: false })
        : AiResolvedTextSettingsSchema.parse({ ...SETTINGS, modelId: address }),
  };
  return aiGraphStep({
    agent: { id: options.agentId ?? "a1", name: "a1" },
    generator: generator as never,
    clock,
    ids: countingIds(options.idPrefix ?? "id"),
    emit: new AiEmitter({ agentId: options.agentId ?? "a1", turnId: "t1", clock, sinks: [(event) => void events.push(event)] }),
    tools: options.runtime ?? null,
    approver: options.approver ?? null,
  });
}

const defaults = (extra: Record<string, unknown> = {}): AiAgentDefaults =>
  AiAgentDefaultsSchema.parse({ model: "p:m", ...extra });

const requestOf = (extra: Record<string, unknown> = {}): AiAgentRequest =>
  AiAgentRequestSchema.parse({ turnId: "t1", input: "hello", ...extra });

async function refusalOf(
  defaultsOf: AiAgentDefaults,
  request: AiAgentRequest,
  options: Options = {},
): Promise<AiRefused> {
  const events = options.events ?? [];
  const started = await start({ defaults: defaultsOf, request, at: AT, step: stepFor({ ...options, events }) });
  expect(isAiRefused(started)).toBe(true);
  // a refusal emits nothing: no turn exists to carry the events
  expect(events).toEqual([]);
  return started as AiRefused;
}

describe("start: a request becomes the first context", () => {
  test("builds the context through its constructors and announces the turn: received, started, the user message", async () => {
    const events: AiAgentEvent[] = [];
    const { runtime } = runtimeWithRuns();
    const step = stepFor({ events, runtime, approver: async () => true });
    const started = await start({
      defaults: defaults({ instructions: "be brief" }),
      request: requestOf({ caller: USER, metadata: { run: "1" } }),
      at: AT,
      step,
    });
    if (isAiRefused(started)) {
      throw new Error(started.error.message);
    }
    expect(started.system && started.system.content[0]).toMatchObject({ text: "be brief" });
    expect(started.messages.map((m) => m.role)).toEqual([AiRole.USER]);
    expect(started.messages[0]).toMatchObject({ caller: USER });
    expect(started.turn).toMatchObject({ turnId: "t1", startedAt: AT, caller: USER });
    expect(started.tools.map((tool) => tool.name).sort()).toEqual(["ask_user_question", "echo", "note"]);
    expect(events.map((event) => event.kind)).toEqual(["request.received", "turn.started", "message.appended"]);
    expect(events[0]).toMatchObject({ modelId: "p:m", metadata: { run: "1" }, userMessageId: started.messages[0]?.id });
    expect(events[2]).toMatchObject({ index: 0, producedBy: "request" });
    expect(step.toolset.specs.size).toBe(3);
  });

  test("a request that narrows the enabled tools gets only those, and never more than the agent has", async () => {
    const { runtime } = runtimeWithRuns();
    const started = await start({
      defaults: defaults({ enabled: ["echo", "note"] }),
      request: requestOf({ tools: ["echo"] }),
      at: AT,
      step: stepFor({ runtime }),
    });
    expect(isAiRefused(started) ? [] : started.tools.map((tool) => tool.name)).toEqual(["echo"]);
    const refused = await refusalOf(defaults({ enabled: ["echo"] }), requestOf({ tools: ["note"] }), { runtime });
    expect(refused).toMatchObject({ stage: "tools", error: { code: "tool_not_enabled", kind: "request" } });
    expect(refused.error.message).toContain("note");
  });

  test("with no approver, a tool that needs approval is not offered, and says why", async () => {
    const { runtime } = runtimeWithRuns();
    const step = stepFor({ runtime });
    const started = await start({ defaults: defaults(), request: requestOf(), at: AT, step });
    expect(isAiRefused(started) ? [] : started.tools.map((tool) => tool.name)).toEqual(["echo"]);
    expect(step.toolset.withheld).toEqual({ note: "needs_approval" });
  });

  test("a history continues from a response, and keeps its conversation", async () => {
    const first = await start({ defaults: defaults(), request: requestOf({ conversationId: "c1" }), at: AT, step: stepFor() });
    if (isAiRefused(first)) {
      throw new Error("refused");
    }
    const step = stepFor();
    const previous = await end({
      agent: step.agent,
      turnId: "t1",
      model: "p:m",
      status: AiTurnOutcome.Completed,
      createdAt: AT,
      step,
      context: { ...first, messages: first.messages, turn: first.turn },
    });
    expect(previous.conversationId).toBeNull();
    const next = await start({
      defaults: defaults(),
      request: requestOf({ turnId: "t2", previous, conversationId: null }),
      at: AT,
      step: stepFor({ idPrefix: "second" }),
    });
    expect(isAiRefused(next) ? next.error : next.messages.map((m) => m.role)).toEqual([AiRole.USER, AiRole.USER]);
  });
});

describe("start: what it refuses, each at its stage, with nothing emitted", () => {
  test("a routing a request raises above the agent's", async () => {
    expect(await refusalOf(defaults(), requestOf({ routing: "assistant" }))).toMatchObject({
      stage: "routing",
      error: { code: "routing_not_allowed" },
    });
  });

  test("an auto-approve a request raises above the agent's, or sets when the agent has none", async () => {
    expect(await refusalOf(defaults(), requestOf({ autoApprove: "read" }))).toMatchObject({
      stage: "tools",
      error: { code: "auto_approve_not_allowed" },
    });
    expect(await refusalOf(defaults({ autoApprove: "read" }), requestOf({ autoApprove: "write" }))).toMatchObject({
      error: { code: "auto_approve_not_allowed" },
    });
  });

  test("permissions a request widens", async () => {
    expect(await refusalOf(defaults(), requestOf({ permissions: { autonomous: true } }))).toMatchObject({
      stage: "tools",
      error: { code: "permissions_not_allowed" },
    });
  });

  test("a request that turns suspending on for an agent that does not suspend", async () => {
    expect(await refusalOf(defaults(), requestOf({ suspend: true }))).toMatchObject({
      stage: "arguments",
      error: { code: "suspend_not_allowed" },
    });
  });

  test("settings the model refuses are returned as they are, at their stage", async () => {
    expect(await refusalOf(defaults(), requestOf(), { settingsError: true })).toMatchObject({
      stage: "settings",
      error: { code: "unknown_model" },
    });
  });

  test("a response and a context together, a response of another agent, and a history that ends mid-batch", async () => {
    const step = stepFor();
    const first = await start({ defaults: defaults(), request: requestOf(), at: AT, step });
    if (isAiRefused(first)) {
      throw new Error("refused");
    }
    const previous = await end({ agent: step.agent, turnId: "t1", model: "p:m", status: AiTurnOutcome.Completed, createdAt: AT, step, context: first });
    const context = { system: null, messages: [user("u0")], tools: [], settings: SETTINGS };
    expect(await refusalOf(defaults(), requestOf({ previous, context }))).toMatchObject({
      stage: "history",
      error: { code: "previous_and_context" },
    });
    expect(await refusalOf(defaults(), requestOf({ previous }), { agentId: "other" })).toMatchObject({
      error: { code: "foreign_previous" },
    });
    const open = { system: null, messages: [user("u0"), asking("a0", { t1: "echo" })], tools: [], settings: SETTINGS };
    expect(await refusalOf(defaults(), requestOf({ context: open }))).toMatchObject({
      error: { code: "context_has_open_calls" },
    });
  });

  test("a history of another conversation than the one named", async () => {
    const context = { system: null, messages: [user("u0"), assistant("a0")], tools: [], settings: SETTINGS };
    const named = { ...context, conversationId: "c-old" };
    expect(await refusalOf(defaults(), requestOf({ context: named, conversationId: "c-new" }))).toMatchObject({
      error: { code: "conversation_id_mismatch" },
    });
  });

  test("an input that is not a user message, and a message from one person on a request for another", async () => {
    expect(await refusalOf(defaults(), requestOf({ input: assistant("x") }))).toMatchObject({
      stage: "input",
      error: { code: "invalid_request" },
    });
    const from = aiMessageFromText(AiRole.USER, "hi", { caller: { id: "bob", name: null, kind: "user" } });
    expect(await refusalOf(defaults(), requestOf({ input: from, caller: USER }))).toMatchObject({
      stage: "input",
      error: { code: "caller_mismatch" },
    });
  });
});

describe("conversationOf", () => {
  test("is the one named, else the history's, else the turn's own id: the first turn is the root", () => {
    expect(conversationOf(requestOf({ conversationId: "c1" }), "t1")).toBe("c1");
    expect(conversationOf(requestOf(), "t1")).toBe("t1");
    const context = { system: null, messages: [user("u0")], tools: [], settings: SETTINGS, conversationId: "c-old" };
    expect(conversationOf(requestOf({ context }), "t1")).toBe("c-old");
  });
});

describe("end: the last context becomes the response", () => {
  test("a completed turn answers with its last assistant message and announces turn.ended", async () => {
    const events: AiAgentEvent[] = [];
    const step = stepFor({ events });
    const first = await start({ defaults: defaults(), request: requestOf(), at: AT, step });
    if (isAiRefused(first)) {
      throw new Error("refused");
    }
    events.length = 0;
    const closed = {
      ...first,
      messages: [...first.messages, assistant("a1", "the answer")],
      turn: { ...first.turn, messages: [...first.turn.messages, assistant("a1", "the answer")] },
    };
    const response = await end({ agent: step.agent, turnId: "t1", model: "p:m", status: AiTurnOutcome.Completed, createdAt: AT, step, context: closed });
    expect(response).toMatchObject({ status: "completed", cause: null, id: "t1" });
    expect(response.answer && response.answer.id).toBe("a1");
    expect(response.output.map((m) => m.id)).toEqual(["a1"]);
    expect(events.map((event) => event.kind)).toEqual(["turn.ended"]);
    expect(events[0]).toMatchObject({ state: "completed", answerMessageId: "a1" });
  });

  test("a request refused before a turn began is a failed response with no context and a label from its stage", async () => {
    const step = stepFor();
    const error = aiCallError({ kind: AiCallErrorKind.Request, code: "invalid_request", message: "bad", retryable: false });
    const response = await end({ agent: step.agent, turnId: "t1", model: "p:m", status: AiTurnOutcome.Failed, createdAt: AT, step, error });
    expect(response).toMatchObject({ status: "failed", context: null, error: { code: "invalid_request" }, cause: { code: "invalid_request" } });
  });

  test("a turn that did not complete is labelled, and a suspended one is not ended", async () => {
    const events: AiAgentEvent[] = [];
    const step = stepFor({ events });
    const first = await start({ defaults: defaults(), request: requestOf(), at: AT, step });
    if (isAiRefused(first)) {
      throw new Error("refused");
    }
    events.length = 0;
    const canceled = await end({ agent: step.agent, turnId: "t1", model: "p:m", status: AiTurnOutcome.Canceled, createdAt: AT, step, context: first, reason: "stop" });
    expect(canceled).toMatchObject({ status: "canceled", reason: "stop", cause: { code: "canceled_by_user" }, answer: null });
    expect(events.map((event) => event.kind)).toEqual(["turn.ended"]);
  });

  test("an answer to a batch the model asked for is not the turn's answer: only an assistant message is", async () => {
    const step = stepFor();
    const first = await start({ defaults: defaults(), request: requestOf(), at: AT, step });
    if (isAiRefused(first)) {
      throw new Error("refused");
    }
    const messages = [asking("a1", { t1: "echo" }), answering("r1", ["t1"])];
    const context = {
      ...first,
      messages: [...first.messages, ...messages],
      turn: { ...first.turn, messages: [...first.turn.messages, ...messages] },
    };
    const response = await end({ agent: step.agent, turnId: "t1", model: "p:m", status: AiTurnOutcome.Completed, createdAt: AT, step, context });
    expect(response.answer).toBeNull();
    expect(response.output.map((m) => m.id)).toEqual(["a1", "r1"]);
  });
});
