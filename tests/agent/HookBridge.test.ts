import { describe, expect, test } from "bun:test";

import { ManualClock } from "@agent-harness/core/Clock";
import { OPERATIONS } from "@agent-harness/core/operations/Names";
import { OperationRunStatus, OperationTrigger } from "@agent-harness/core/operations/Run";
import { AiEmitter } from "@agent-harness/agent/events/Emitter";
import {
  AiAskDeclinedEvent,
  AiAskExpiredEvent,
  AiJobSettledEvent,
  AiJobStartedEvent,
  AiOperationCompletedEvent,
  AiPermissionDeniedEvent,
  AiPermissionRequestedEvent,
  AiToolResultEvent,
} from "@agent-harness/agent/events/Kinds";
import type { AiAgentEvent } from "@agent-harness/agent/events/Kinds";
import { HOOK_EVENTS, HOOK_EVENT_NAMES, HookBridge, HookDispatcher, HookStatus, TurnHooks, hookRecorderFor } from "@agent-harness/agent/hooks/index";
import type { HookEventName, HookPayload } from "@agent-harness/agent/hooks/index";
import { askUserQuestionSpec } from "@agent-harness/agent/tools/Ask";
import { AiToolErrorKind, aiToolFailedWith } from "@agent-harness/agent/tools/Contract";
import { AT, ScriptedGenerator, answer, toolCall } from "./EngineSupport";
import { FakeRuntime, runDefault } from "./DefaultSupport";
import { approverSaying } from "./harnessSupport";

/** The events that already have an emitter: the ones the bridge fires. */
const EMITTED = HOOK_EVENT_NAMES.filter((name) => HOOK_EVENTS[name].status === HookStatus.Emitted && HOOK_EVENTS[name].source.kinds.length > 0);

/**
 * An emitter whose events go through the bridge into a dispatcher with one observer per emitted event: `fired` is what those
 * observers were given, `events` what the turn recorded (the `hook.*` events included).
 */
function bridged() {
  const clock = new ManualClock(AT);
  const events: AiAgentEvent[] = [];
  const fired: HookPayload[] = [];
  const dispatcher = new HookDispatcher();
  for (const name of EMITTED) {
    dispatcher.register({ id: `see_${name}`, event: name, handler: (payload) => void fired.push(payload) });
  }
  const emit = new AiEmitter({ agentId: "agt-1", turnId: "t1", clock, sinks: [(event) => void events.push(event)] });
  const hooks = new TurnHooks({
    dispatcher,
    context: { sessionId: "s1", tenant: "acme", turnId: "t1" },
    now: () => clock.now(),
    seq: () => emit.seq,
    record: hookRecorderFor(emit),
  });
  emit.addSink(new HookBridge(hooks).sink);
  return {
    emit,
    hooks,
    events,
    dispatcher,
    /** What the observers of `event` were given, after the queued deliveries ran. */
    async firedFor(event: HookEventName): Promise<HookPayload[]> {
      await dispatcher.idle("t1", 2000);
      return fired.filter((payload) => payload.event === event);
    },
  };
}

const call = { callId: "c1", toolUseId: "tu-9", step: 1, name: "run_tests", sourceMessageId: "m1", sourceContentIndex: 0 } as const;
const ask = { id: "ask-1", title: "Which?", subject: { kind: "turn", id: "t1" }, questions: [{ id: "q1", title: "Which colour?" }] } as const;
const approval = {
  id: "perm-1",
  title: "Write outside the folder",
  subject: { kind: "turn", id: "t1" },
  approves: "permission",
  context: { capability: "fs_write", scope: "/tmp", duration: "turn" },
} as const;
const base = { session_id: "s1", tenant: "acme", turn_id: "t1" };

describe("the bridge fires the events that have an emitter, with the real fields", () => {
  test.each([
    [
      "task_created",
      (emit: AiEmitter) => emit.emit(AiJobStartedEvent, { jobId: "j1", tool: "run_tests", callId: "tu-9", state: "running" }),
      { job_id: "j1", tool_name: "run_tests", call_id: "tu-9", state: "running" },
    ],
    [
      "task_completed",
      (emit: AiEmitter) => emit.emit(AiJobSettledEvent, { jobId: "j1", tool: "run_tests", callId: "tu-9", state: "succeeded" }),
      { job_id: "j1", tool_name: "run_tests", call_id: "tu-9", state: "succeeded" },
    ],
    [
      "post_compact",
      (emit: AiEmitter) =>
        emit.emit(AiOperationCompletedEvent, {
          node: "summarize",
          run: {
            id: "run_1",
            tenant: "acme",
            sessionId: "s1",
            timelineId: "tl1",
            turnId: "t1",
            aspect: "summaries",
            operation: OPERATIONS["summaries.session"].id,
            trigger: OperationTrigger.Turn,
            status: OperationRunStatus.Ok,
            result: {
              scope: "turns",
              summary_message_id: "sum-1",
              covers: 4,
              kept_messages: ["u2"],
              skipped_messages: [],
              tokens: 100,
              target_tokens: 120,
              over_budget: false,
              estimated_tokens_before: 900,
              estimated_tokens_after: 300,
              address: "test:m",
              limit: 500,
            },
            settingsDigest: "d",
            inputDigest: "i",
            startedAt: AT,
            finishedAt: AT,
          },
          attempts: [],
        }),
      {
        node: "summarize",
        scope: "turns",
        summary_message_id: "sum-1",
        covers: 4,
        kept_messages: ["u2"],
        skipped_messages: [],
        estimated_tokens_before: 900,
        estimated_tokens_after: 300,
        address: "test:m",
        limit: 500,
        over_budget: false,
      },
    ],
    [
      "permission_request",
      (emit: AiEmitter) => emit.emit(AiPermissionRequestedEvent, { ask: approval, call: null, deadline: new Date("2031-01-01T00:00:00Z") }),
      {
        via: "permission",
        ask_id: "perm-1",
        title: "Write outside the folder",
        tool_name: null,
        capability: "fs_write",
        scope: "/tmp",
        duration: "turn",
        access: null,
        deadline: "2031-01-01T00:00:00.000Z",
      },
    ],
    [
      "permission_denied",
      (emit: AiEmitter) => emit.emit(AiPermissionDeniedEvent, { ask: approval, call: null, decidedBy: "timeout", reason: "nobody answered" }),
      { via: "permission", ask_id: "perm-1", decided_by: "timeout", reason: "nobody answered", tool_name: null },
    ],
    [
      "elicitation_result",
      (emit: AiEmitter) =>
        emit.emit(AiAskDeclinedEvent, {
          ask,
          call: null,
          answer: { askId: "ask-1", by: "ana", at: AT, outcome: "declined", reason: "not now" },
        }),
      { result: "declined", ask_id: "ask-1", by: "ana", reason: "not now", replies: [], seconds: null },
    ],
    [
      "elicitation_result",
      (emit: AiEmitter) => emit.emit(AiAskExpiredEvent, { ask, call: null, seconds: 30 }),
      { result: "expired", ask_id: "ask-1", by: null, reason: null, replies: [], seconds: 30 },
    ],
  ])("%s", async (name, make, fields) => {
    const world = bridged();
    await make(world.emit);
    const [payload, ...more] = await world.firedFor(name as HookEventName);
    expect(more).toEqual([]);
    expect(payload).toMatchObject({ event: name, ...base, seq: 1, ...fields });
    // the instant and the number are the loop event's own
    expect(payload?.["at"]).toBe(AT.toISOString());
  });

  test("a tool failure fires post_tool_use_failure with the call and the error; a call that succeeded does not", async () => {
    const world = bridged();
    const failed = { ...call, state: "failed", attempt: 2, error: { kind: "target", code: "exit_1", message: "it broke", retryable: false } } as const;
    await world.emit.emit(AiToolResultEvent, { call: failed, why: null });
    await world.emit.emit(AiToolResultEvent, { call: { ...call, toolUseId: "tu-10", state: "denied", error: { kind: "denied", code: "no", message: "no", retryable: false } }, why: null });
    const fired = await world.firedFor("post_tool_use_failure");
    expect(fired).toHaveLength(1);
    expect(fired[0]).toMatchObject({
      tool_name: "run_tests",
      tool_use_id: "tu-9",
      tool_input: {},
      attempt: 2,
      error: { kind: "target", code: "exit_1", message: "it broke", retryable: false },
      why: null,
    });
  });
});

describe("the bridge through a turn of the default graph", () => {
  const runtime = (): FakeRuntime => new FakeRuntime(() => aiToolFailedWith(AiToolErrorKind.Target, "boom", "it broke"));

  test("an answer is shown: message_display carries the assistant message", async () => {
    const world = bridged();
    await runDefault(runtime(), new ScriptedGenerator(answer("All done.")), { emit: world.emit });
    const [shown] = await world.firedFor("message_display");
    expect(shown).toMatchObject({ ...base, role: "assistant", text: "All done.", produced_by: "model" });
  });

  test("a call a person is asked about and refuses: permission_request, then permission_denied", async () => {
    const world = bridged();
    await runDefault(runtime(), new ScriptedGenerator(toolCall("save"), answer("ok")), { emit: world.emit, hooks: world.hooks, approver: approverSaying(false) }, true);
    const [asked] = await world.firedFor("permission_request");
    expect(asked).toMatchObject({ ...base, via: "tool_approval", tool_name: "save", tool_use_id: "tu-1", access: "write", capability: null });
    const [refused] = await world.firedFor("permission_denied");
    expect(refused).toMatchObject({ ...base, via: "tool_approval", tool_name: "save", tool_use_id: "tu-1" });
    expect(String(refused?.["reason"]).length).toBeGreaterThan(0);
  });

  test("a tool that fails: post_tool_use_failure with the tool's error", async () => {
    const world = bridged();
    await runDefault(runtime(), new ScriptedGenerator(toolCall("lookup", { input: { q: "x" } }), answer("could not")), { emit: world.emit });
    const [failed] = await world.firedFor("post_tool_use_failure");
    expect(failed).toMatchObject({ ...base, tool_name: "lookup", tool_input: { q: "x" }, error: { kind: "target", code: "boom", message: "it broke" } });
  });

  test("a question to the person and its answer: elicitation, then elicitation_result with the replies", async () => {
    const world = bridged();
    const question = { title: "Colour", questions: [{ id: "q1", title: "Which colour?" }] };
    await runDefault(
      runtime(),
      new ScriptedGenerator(toolCall("ask_user_question", { input: question }), answer("blue then")),
      { emit: world.emit, approver: approverSaying(true) },
      true,
      { clientTools: [askUserQuestionSpec()] },
    );
    const [asked] = await world.firedFor("elicitation");
    expect(asked).toMatchObject({ ...base, title: "Colour", tool_name: "ask_user_question", questions: [{ id: "q1", title: "Which colour?", multiple: false, required: true }] });
    const [result] = await world.firedFor("elicitation_result");
    expect(result).toMatchObject({ ...base, result: "answered", by: "ana", replies: [{ question_id: "q1", chosen: [], custom: "blue" }] });
  });
});

describe("the turn's record of the hooks", () => {
  test("each delivery leaves hook.started then hook.completed in the turn's events, numbered after the event that caused it", async () => {
    const world = bridged();
    await world.emit.emit(AiJobStartedEvent, { jobId: "j1", tool: "run_tests", callId: "tu-9", state: "running" });
    await world.firedFor("task_created");
    await world.hooks.settle();
    expect(world.events.map((event) => event.kind)).toEqual(["job.started", "hook.started", "hook.completed"]);
    expect(world.events.map((event) => event.seq)).toEqual([1, 2, 3]);
    expect(world.events[1]).toMatchObject({ hookId: "see_task_created", hookEvent: "task_created", hookKind: "observe" });
    expect(world.events[2]).toMatchObject({ hookId: "see_task_created", decision: null });
  });
});
