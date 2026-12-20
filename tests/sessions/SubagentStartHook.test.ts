import { describe, expect, test } from "bun:test";

import { HookDispatcher, HookEvent } from "@agent-harness/agent";
import { SubagentStartPayloadSchema } from "@agent-harness/agent/hooks/events/index";
import type { HookPayload } from "@agent-harness/agent";
import { generate } from "@agent-harness/sessions/services/SessionGeneration";
import { SessionDelegateRunner } from "@agent-harness/sessions/services/SessionSubAgents";
import { executeTurn, startTurn } from "@agent-harness/sessions/services/SessionTurns";
import { ScriptedGenerator, ann, answer, callThenAnswer, childrenOfLead, delegateAgent, subAgentWorld } from "./SubAgentSupport";

const task = "who owns atlas?";
const researcher = () => ({
  name: "researcher",
  description: "Finds who owns what.",
  maxSteps: 5,
  maxSeconds: 30,
  agent: delegateAgent("researcher", new ScriptedGenerator(answer("platform-team"))),
});

/** A lead that calls the researcher, with hooks on `events` that all write to one ordered list. */
async function world(events: readonly string[]) {
  const base = await subAgentWorld(callThenAnswer("researcher", task), () => [researcher()]);
  const dispatcher = new HookDispatcher();
  const seen: HookPayload[] = [];
  for (const event of events) {
    dispatcher.register({ id: `see_${event}`, event, handler: (payload) => void seen.push(payload) });
  }
  return { ...base, env: { ...base.env, hooks: dispatcher }, dispatcher, seen };
}

describe("subagent_start", () => {
  test("a foreground delegate reports its terminal outcome in the parent session", async () => {
    const w = await world([HookEvent.SubagentEnd]);
    await generate(w.env, { caller: ann, sessionId: w.session.id, message: "Who owns atlas?" });
    await w.dispatcher.idle(null, 2_000);
    const [child] = await childrenOfLead(w);
    expect(w.seen).toMatchObject([{
      event: HookEvent.SubagentEnd, session_id: w.session.id, parent_session_id: w.session.id,
      child_session_id: child?.id, job_id: null, status: "completed",
    }]);
  });

  test("a delegate run fires it once with the child's scope, before the child's own first event", async () => {
    const w = await world([HookEvent.SubagentStart, HookEvent.SessionStart]);
    const out = await generate(w.env, { caller: ann, sessionId: w.session.id, message: "Who owns atlas?" });
    await w.dispatcher.idle(out.turn.id, 2000);
    const [child] = await childrenOfLead(w);
    const childTurn = (await w.uow.turns.onTimeline(child!.activeTimelineId as string))[0]!;
    await w.uow.commit();
    await w.dispatcher.idle(childTurn.id, 2000);

    const starts = w.seen.filter((payload) => payload.event === HookEvent.SubagentStart);
    expect(starts).toHaveLength(1);
    expect(starts[0]).toMatchObject({
      session_id: child!.id,
      turn_id: childTurn.id,
      agent_name: "researcher",
      child_session_id: child!.id,
      child_turn_id: childTurn.id,
      parent_session_id: w.session.id,
      parent_turn_id: out.turn.id,
      parent_call_id: child!.parentCallId,
      task_chars: task.length,
      max_steps: 5,
      max_seconds: 30,
    });
    expect(JSON.stringify(starts[0])).not.toContain(task);
    const childFirst = w.seen.findIndex((payload) => payload.event === HookEvent.SessionStart && payload.session_id === child!.id);
    expect(w.seen.indexOf(starts[0]!)).toBeLessThan(childFirst);
  });

  test("a delegate that names no limit fires a payload that fits the schema", async () => {
    const base = await subAgentWorld(callThenAnswer("researcher", task), () => [{ ...researcher(), maxSteps: undefined, maxSeconds: undefined }]);
    const dispatcher = new HookDispatcher();
    const seen: HookPayload[] = [];
    dispatcher.register({ id: "see", event: HookEvent.SubagentStart, handler: (payload) => void seen.push(payload) });
    const out = await generate({ ...base.env, hooks: dispatcher }, { caller: ann, sessionId: base.session.id, message: "Who owns atlas?" });
    await dispatcher.idle(out.turn.id, 2000);
    const [child] = await childrenOfLead(base);
    const childTurn = (await base.uow.turns.onTimeline(child!.activeTimelineId as string))[0]!;
    await base.uow.commit();
    await dispatcher.idle(childTurn.id, 2000);
    expect(seen).toHaveLength(1);
    expect(SubagentStartPayloadSchema.safeParse(seen[0]).success).toBe(true);
  });

  test("a delegate that fails to start emits nothing", async () => {
    const w = await world([HookEvent.SubagentStart]);
    const failing = { startTurn: async () => Promise.reject(new Error("no turn")), executeTurn } as unknown as { startTurn: typeof startTurn; executeTurn: typeof executeTurn };
    const runner = new SessionDelegateRunner(w.env, failing, w.session.id, "turn_parent");
    await expect(
      runner.run({ delegate: researcher(), task, callId: "call_1", budget: { maxSteps: 5, maxSeconds: 30 } } as never),
    ).rejects.toThrow("no turn");
    await w.dispatcher.idle("turn_parent", 200);
    expect(w.seen).toHaveLength(0);
  });

  test("without a dispatcher the delegate run is the same", async () => {
    const w = await subAgentWorld(callThenAnswer("researcher", task), () => [researcher()]);
    expect(w.env.hooks).toBeNull();
    const out = await generate(w.env, { caller: ann, sessionId: w.session.id, message: "Who owns atlas?" });
    expect(out.turn.state).toBe("final_answer");
    expect(await childrenOfLead(w)).toHaveLength(1);
  });
});
