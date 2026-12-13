import { describe, expect, test } from "bun:test";

import { AiAgent } from "@agent-harness/agent/Agent";
import { AiEmitter } from "@agent-harness/agent/events/Emitter";
import type { AiAgentEvent } from "@agent-harness/agent/events/Kinds";
import { HookBridge, HookDispatcher, TurnHooks } from "@agent-harness/agent/hooks/index";
import type { HookPayload } from "@agent-harness/agent/hooks/index";
import { askUserQuestionSpec } from "@agent-harness/agent/tools/Ask";
import { AiToolErrorKind, aiToolFailedWith } from "@agent-harness/agent/tools/Contract";
import { ManualClock } from "@agent-harness/core/Clock";
import { AiCallErrorKind } from "@agent-harness/core/Errors";
import { aiCallError } from "@agent-harness/core/generation/index";
import { FakeRuntime, runDefault } from "./DefaultSupport";
import { AT, ScriptedGenerator, answer, toolCall } from "./EngineSupport";
import { approverSaying } from "./harnessSupport";

/** A turn of the default graph whose loop events go through the bridge into one `notification` observer. */
function world(hooked = true) {
  const clock = new ManualClock(AT);
  const events: AiAgentEvent[] = [];
  const seen: HookPayload[] = [];
  const dispatcher = new HookDispatcher();
  dispatcher.register({ id: "see", event: "notification", handler: (payload) => void seen.push(payload) });
  const emit = new AiEmitter({ agentId: "agt-1", turnId: "t1", clock, sinks: [(event) => void events.push(event)] });
  if (hooked) {
    const hooks = new TurnHooks({
      dispatcher,
      context: { sessionId: "s1", tenant: "acme", turnId: "t1" },
      now: () => clock.now(),
      seq: () => emit.seq,
    });
    emit.addSink(new HookBridge(hooks).sink);
  }
  return {
    emit,
    events,
    async notifications(): Promise<HookPayload[]> {
      await dispatcher.idle("t1", 2000);
      return seen;
    },
  };
}

const runtime = (): FakeRuntime => new FakeRuntime(() => aiToolFailedWith(AiToolErrorKind.Target, "boom", "it broke"));
const base = { session_id: "s1", tenant: "acme", turn_id: "t1", origin_session_id: null };
const down = aiCallError({ kind: AiCallErrorKind.Request, code: "invalid_request", message: "no such model", retryable: false });

describe("notification: derived from the loop's events", () => {
  test("a call held for approval: approval_needed with the ask and the tool name", async () => {
    const w = world();
    await runDefault(runtime(), new ScriptedGenerator(toolCall("save", { input: { secret: "s3cr3t" } }), answer("ok")), { emit: w.emit, approver: approverSaying(true) }, true);
    const [first] = await w.notifications();
    expect(first).toMatchObject({ ...base, kind: "approval_needed", title: "Approval needed", ref: "approve:tu-1", tool_use_id: "tu-1", tool_name: "save", state: null });
  });

  test("a question to the person: question_waiting", async () => {
    const w = world();
    const question = { title: "Colour", questions: [{ id: "q1", title: "Which colour?" }] };
    await runDefault(
      runtime(),
      new ScriptedGenerator(toolCall("ask_user_question", { input: question }), answer("done")),
      { emit: w.emit, approver: approverSaying(true) },
      true,
      { clientTools: [askUserQuestionSpec()] },
    );
    const [first] = await w.notifications();
    expect(first).toMatchObject({ ...base, kind: "question_waiting", title: "A question is waiting", tool_name: "ask_user_question", state: null });
    expect(first?.["ref"]).toEqual(expect.any(String));
  });

  test("no argument and no content reaches the payload", async () => {
    const w = world();
    await runDefault(runtime(), new ScriptedGenerator(toolCall("save", { input: { secret: "s3cr3t" } }), answer("All done.")), { emit: w.emit, approver: approverSaying(true) }, true);
    const text = JSON.stringify(await w.notifications());
    expect(text).not.toContain("s3cr3t");
    expect(text).not.toContain("All done.");
  });

  test("with no hooks the turn records the same events", async () => {
    const plain = world(false);
    const hooked = world();
    await runDefault(runtime(), new ScriptedGenerator(answer("hi")), { emit: plain.emit });
    await runDefault(runtime(), new ScriptedGenerator(answer("hi")), { emit: hooked.emit });
    expect(plain.events.map((event) => event.kind)).toEqual(hooked.events.map((event) => event.kind));
  });
});

describe("notification: through an agent's turn", () => {
  const failing = (): AiAgent => new AiAgent("a", { model: "test:m", client: new ScriptedGenerator(down) });

  test("a finished turn: turn_finished with the state", async () => {
    const agent = new AiAgent("a", { model: "test:m", client: new ScriptedGenerator(answer("All done.")) });
    const seen: HookPayload[] = [];
    agent.onHook("notification", (payload) => void seen.push(payload));
    const response = await agent.request("hi", { hooks: { sessionId: "s1", tenant: "acme" } });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(seen).toMatchObject([{ kind: "turn_finished", title: "Turn finished", ref: null, tool_name: null, state: "completed", session_id: "s1", turn_id: response.id }]);
  });

  test("a failed turn: turn_failed with the state", async () => {
    const agent = failing();
    const seen: HookPayload[] = [];
    agent.onHook("notification", (payload) => void seen.push(payload));
    const response = await agent.request("hi", { hooks: { sessionId: "s1", tenant: "acme" } });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(seen).toMatchObject([{ kind: "turn_failed", title: "Turn failed", state: "failed", session_id: "s1", turn_id: response.id, origin_session_id: null }]);
  });

  test("a sub-agent's turn names the lead's session", async () => {
    const agent = failing();
    const seen: HookPayload[] = [];
    agent.onHook("notification", (payload) => void seen.push(payload));
    await agent.request("hi", { hooks: { sessionId: "child", tenant: "acme" }, metadata: { origin_session_id: "lead" } });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(seen).toMatchObject([{ kind: "turn_failed", session_id: "child", origin_session_id: "lead" }]);
  });
});
