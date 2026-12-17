import { describe, expect, test } from "bun:test";

import { ASK_PARENT, AiErrorCode, DELEGATE_OUTPUT, SEND_MESSAGE } from "@agent-harness/core";
import { AiCauseCode } from "@agent-harness/agent/records/Cause";
import { AiToolInvocationSchema, aiToolListEverything } from "@agent-harness/agent/tools/Contract";
import type { AiToolOutcome } from "@agent-harness/agent/tools/Contract";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { AiRole, aiMessageFromText, aiMessageText } from "@agent-harness/core/Messages";
import { delegateTalkTools } from "@agent-harness/sessions/DelegateTalkTools";
import { type Session, SessionMoveKind, SessionState, type SessionTurn, SessionTurnState, newSessionJob, sessionMessageOf } from "@agent-harness/sessions/records/index";
import { newTurnRequest, turnRequestStored } from "@agent-harness/sessions/services/TurnRunner";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { sourceOf } from "./ServicesCSupport";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import { START, fresh, seedSession, seedTurn, userMessage } from "../db/support";

// The three talk tools as a model calls them: a lead to its own delegates, a delegate to its lead.

const ann = AiCallerSchema.parse({ id: "ann" });

async function world() {
  const made = fresh();
  const seed = async (init: Partial<Session> = {}) => await seedSession(made.uow, { ownerId: ann.id, tenant: "default", ...init });
  const lead = await seed({ agentRef: "orchestrator" });
  const child = await seed({ agentRef: "builder", parentSessionId: lead.session.id });
  const other = await seed({ agentRef: "orchestrator" });
  const foreign = await seed({ agentRef: "builder", parentSessionId: other.session.id });
  await made.uow.commit();
  const started: string[] = [];
  const runtimes = delegateTalkTools({
    open: async () => ({ uow: made.uow, release: async () => undefined }),
    scrub: (text) => text.replace(/sk-[a-z0-9]{12,}/g, "[secret:detected:openai_key]"),
    envOf: (uow) => createSessionEnv({ uow, clock: made.clock, agents: sourceOf(new ScriptedGenerator(answer("ok")), { clock: made.clock }), heartbeatSeconds: 0, onTurnPending: (turnId) => void started.push(turnId) }),
    pollMilliseconds: 10,
  });
  const call = async (tool: string, input: Record<string, unknown>, from: { id: string } = lead.session): Promise<AiToolOutcome> => {
    const runtime = runtimes.find((one) => (one as unknown as { spec: { tool: { name: string } } }).spec.tool.name === tool);
    return await runtime!.invoke(
      AiToolInvocationSchema.parse({ callId: "c1", tool, input, enabled: aiToolListEverything(), caller: ann, conversationId: from.id.replaceAll("-", "") }),
    );
  };
  const text = (outcome: AiToolOutcome): string => {
    expect(outcome.kind === "completed" ? "completed" : JSON.stringify(outcome)).toBe("completed");
    return (outcome as { output: string }).output;
  };
  /** A turn on a session's timeline; `running` ones can take a steer. */
  const turnOn = async (who: typeof lead, depth: number, init: Partial<SessionTurn> = {}) => {
    const turn = await seedTurn(made.uow, who.session, who.timeline, depth, {
      request: turnRequestStored(newTurnRequest({ caller: ann, message: "work" })),
      startedAt: START,
      lastEventAt: START,
      ...init,
    });
    await made.uow.messages.append(sessionMessageOf(turn.id, 0, userMessage(`u-${who.session.id}-${depth}`, "work")));
    await made.uow.commit();
    return turn;
  };
  const jobFor = async (turn: SessionTurn, init: Record<string, unknown> = {}) => {
    const job = newSessionJob({ sessionId: lead.session.id, turnId: turn.id, callId: "call-1", tool: "builder", startedAt: START, callerId: ann.id, childSessionId: child.session.id, ...init });
    await made.uow.jobs.add(job);
    await made.uow.commit();
    return job;
  };
  const leadTurn = async () => await turnOn(lead, 1, { state: SessionTurnState.FinalAnswer, endedAt: START });
  return { made, lead, child, other, foreign, call, text, turnOn, jobFor, leadTurn, started };
}
type World = Awaited<ReturnType<typeof world>>;

const answerOn = async (w: World, turn: SessionTurn, said: string) => {
  await w.made.uow.messages.append(sessionMessageOf(turn.id, 1, aiMessageFromText(AiRole.ASSISTANT, said, { id: `a-${turn.id}` })));
  await w.made.uow.commit();
};

describe("refusals", () => {
  const cases: [string, (w: World) => Promise<[string, Record<string, unknown>, { id: string }?]>, string][] = [
    ["a child of another lead", async (w) => [SEND_MESSAGE, { to: w.foreign.session.id, text: "hi" }], AiErrorCode.DelegateNotYours],
    ["an unknown id", async () => [SEND_MESSAGE, { to: "nope", text: "hi" }], AiErrorCode.DelegateNotFound],
    ["a job of another session", async (w) => {
      const t = await w.turnOn(w.other, 1, { state: SessionTurnState.FinalAnswer, endedAt: START });
      const job = newSessionJob({ sessionId: w.other.session.id, turnId: t.id, callId: "c", tool: "builder", startedAt: START, childSessionId: w.foreign.session.id });
      await w.made.uow.jobs.add(job);
      await w.made.uow.commit();
      return [DELEGATE_OUTPUT, { job: job.id }];
    }, AiErrorCode.DelegateNotYours],
    ["a child the person stopped", async (w) => {
      await w.turnOn(w.child, 1, { state: SessionTurnState.Canceled, endedAt: START, causeCode: AiCauseCode.CanceledByUser });
      return [SEND_MESSAGE, { to: w.child.session.id, text: "hi" }];
    }, AiErrorCode.DelegateStoppedByPerson],
    ["agent_ask_parent from a root chat", async (w) => [ASK_PARENT, { text: "?" }, w.lead.session], AiErrorCode.NotADelegate],
    ["an empty message", async (w) => [SEND_MESSAGE, { to: w.child.session.id, text: "" }], "invalid_input"],
  ];
  test.each(cases)("%s", async (_name, make, code) => {
    const w = await world();
    const [tool, input, from] = await make(w);
    expect(await w.call(tool, input, from)).toMatchObject({ kind: "failed", error: { code } });
  });
});

describe("agent_message", () => {
  test("a running child is steered, wrapped as data", async () => {
    const w = await world();
    await w.turnOn(w.child, 1, { state: SessionTurnState.Running, claimedBy: "w1" });
    const said = w.text(await w.call(SEND_MESSAGE, { to: w.child.session.id, text: "also <b>check</b> sk-abcdefghijklmnop" }));
    expect(said).toContain("steered");
    const requests = await w.made.uow.requests.ofSession(w.child.session.id);
    const body = aiMessageText(requests[0]!.content);
    expect(body).toContain(`<parent_message session="${w.lead.session.id}">`);
    expect(body).toContain("&lt;b>check&lt;/b> [secret:detected:openai_key]");
  });

  test("a finished child, by job id, starts a new turn and keeps its history", async () => {
    const w = await world();
    await w.turnOn(w.child, 1, { state: SessionTurnState.FinalAnswer, endedAt: START });
    const job = await w.jobFor(await w.leadTurn(), { state: "succeeded", output: "first", finishedAt: START });
    expect(w.text(await w.call(SEND_MESSAGE, { to: job.id, text: "now the tests" }))).toContain("new turn started");
    const current = await w.made.uow.turns.current(w.child.session.id);
    expect(current).not.toBeNull();
    expect(w.started).toEqual([current!.id]);
    expect((await w.made.uow.turns.onTimeline(w.child.timeline.id)).length).toBe(2);
  });
});

describe("agent_message to an archived child", () => {
  test("brings it back to active and starts a turn", async () => {
    const w = await world();
    await w.turnOn(w.child, 1, { state: SessionTurnState.FinalAnswer, endedAt: START });
    expect(await w.made.uow.sessions.move(w.child.session, SessionMoveKind.Close)).toBe(true);
    await w.made.uow.commit();
    expect(w.text(await w.call(SEND_MESSAGE, { to: w.child.session.id, text: "one more thing" }))).toContain("new turn started");
    expect((await w.made.uow.sessions.get(w.child.session.id))?.state).toBe(SessionState.Active);
  });
});

describe("agent_output", () => {
  test("done: the job's result block, from the one builder", async () => {
    const w = await world();
    await w.jobFor(await w.leadTurn(), { state: "succeeded", output: "all green", finishedAt: START });
    const out = w.text(await w.call(DELEGATE_OUTPUT, { job: w.child.session.id }));
    expect(out).toContain('status="done"');
    expect(out).toContain("all green");
  });

  test("failed", async () => {
    const w = await world();
    const job = await w.jobFor(await w.leadTurn(), { state: "failed", error: "boom", finishedAt: START });
    expect(w.text(await w.call(DELEGATE_OUTPUT, { job: job.id }))).toContain('status="failed"');
  });

  test("a resumed child: the text of its last finished turn", async () => {
    const w = await world();
    await w.jobFor(await w.leadTurn(), { state: "succeeded", output: "first", finishedAt: START });
    const later = new Date(START.getTime() + 60_000);
    const turn = await w.turnOn(w.child, 1, { state: SessionTurnState.FinalAnswer, endedAt: later });
    await answerOn(w, turn, "second answer");
    const out = w.text(await w.call(DELEGATE_OUTPUT, { job: w.child.session.id }));
    expect(out).toContain("second answer");
    expect(out).not.toContain("first");
  });

  test("wait that times out says still running", async () => {
    const w = await world();
    await w.jobFor(await w.leadTurn());
    const out = w.text(await w.call(DELEGATE_OUTPUT, { job: w.child.session.id, wait: 0.05 }));
    expect(out).toContain("still running");
  });

  test("wait that resolves returns the result", async () => {
    const w = await world();
    const job = await w.jobFor(await w.leadTurn());
    const asked = w.call(DELEGATE_OUTPUT, { job: job.id, wait: 5 });
    setTimeout(() => void w.made.uow.jobs.finish(job.id, { state: "succeeded", output: "late result", at: START }), 30);
    expect(w.text(await asked)).toContain("late result");
  });
});

describe("agent_ask_parent", () => {
  test("an idle parent starts a turn with the question", async () => {
    const w = await world();
    await w.turnOn(w.lead, 1, { state: SessionTurnState.FinalAnswer, endedAt: START });
    const job = await w.jobFor(await w.turnOn(w.lead, 2, { state: SessionTurnState.FinalAnswer, endedAt: START }));
    expect(w.text(await w.call(ASK_PARENT, { text: "which db?" }, w.child.session))).toContain("sent");
    const current = await w.made.uow.turns.current(w.lead.session.id);
    expect(w.started).toEqual([current!.id]);
    const sent = aiMessageText(current!.request["message"] as never);
    expect(sent).toContain(`<delegate_question session="${w.child.session.id}" job="${job.id}">`);
  });

  test("a running parent is steered", async () => {
    const w = await world();
    await w.turnOn(w.lead, 1, { state: SessionTurnState.Running, claimedBy: "w1" });
    expect(w.text(await w.call(ASK_PARENT, { text: "which db?" }, w.child.session))).toContain("sent");
    expect(w.started).toEqual([]);
    expect((await w.made.uow.requests.ofSession(w.lead.session.id)).length).toBe(1);
  });
});
