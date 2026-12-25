import { describe, expect, test } from "bun:test";

import { AiRole, AiMessageSchema, aiMessageFromText } from "@agent-harness/core/Messages";
import { SessionState, SessionTurnState, sessionMessageOf } from "@agent-harness/sessions/records/index";
import { TURN_ENDED_OPEN_CALL_REASON } from "@agent-harness/sessions/Hydrate";
import { answerTurn } from "@agent-harness/sessions/services/SessionAnswers";
import { expireWaitingTurns } from "@agent-harness/sessions/services/SessionResolution";
import { requestCancel } from "@agent-harness/sessions/services/SessionCancel";
import { generate } from "@agent-harness/sessions/services/SessionGeneration";
import { recoverStaleTurns, timeOutTurn } from "@agent-harness/sessions/services/SessionRecovery";
import { sendMessage } from "@agent-harness/sessions/services/SessionQueue";
import { executeTurn, startTurn } from "@agent-harness/sessions/services/SessionTurns";
import { newTurnRequest, turnRequestStored } from "@agent-harness/sessions/services/TurnRunner";
import { runtimeWithRuns } from "../agent/harnessSupport";
import { ScriptedGenerator, answer, toolCall } from "../agent/EngineSupport";
import { START, ann, currentState, freshEnv, seedTurn, twoProcesses, until } from "./ServicesCSupport";

class SlowGenerator extends ScriptedGenerator {
  constructor(
    private readonly delayMs: number,
    ...script: ConstructorParameters<typeof ScriptedGenerator>
  ) {
    super(...script);
  }

  override async generate(...args: Parameters<ScriptedGenerator["generate"]>): ReturnType<ScriptedGenerator["generate"]> {
    await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    return super.generate(...args);
  }

  override async *stream(...args: Parameters<ScriptedGenerator["stream"]>): ReturnType<ScriptedGenerator["stream"]> {
    await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    yield* super.stream(...args);
  }
}

const minutes = (count: number): Date => new Date(START.getTime() + count * 60_000);

async function crashedTurn(env: Awaited<ReturnType<typeof freshEnv>>, init: { lastEventAt: Date }) {
  const { uow, session, timeline } = env;
  const turn = await seedTurn(uow, session, timeline, 1, {
    state: SessionTurnState.Running,
    claimedBy: "dead-worker",
    startedAt: START,
    lastEventAt: init.lastEventAt,
    request: turnRequestStored(newTurnRequest({ caller: ann, message: "note it" })),
  });
  const user = aiMessageFromText(AiRole.USER, "note it", { id: "m-user" });
  const asking = AiMessageSchema.parse({
    id: "m-asking",
    role: AiRole.ASSISTANT,
    content: [{ kind: "tool_use", toolUseId: "tu-1", name: "note", input: { text: "hi" } }],
  });
  await uow.messages.append(sessionMessageOf(turn.id, 0, user));
  await uow.messages.append(sessionMessageOf(turn.id, 1, asking));
  await uow.commit();
  return turn;
}

describe("cancel: a turn is stopped from any process", () => {
  test("a pending turn is closed canceled at once, with the cause that says who asked, and the session is free again", async () => {
    const env = await freshEnv(new ScriptedGenerator(answer("never")));
    const started = await startTurn(env.env, { caller: ann, sessionId: env.session.id, message: "go" });
    await env.uow.commit();

    const out = await requestCancel(env.env, { caller: ann, sessionId: env.session.id, reason: "changed my mind" });
    await env.uow.commit();

    expect(out).toMatchObject({ changed: true, cancelling: false });
    expect(out.turn).toMatchObject({ id: started.turn.id, state: SessionTurnState.Canceled, causeCode: "canceled_by_user" });
    expect(await env.uow.turns.inFlight(env.session.id)).toBe(false);
    expect(await requestCancel(env.env, { caller: ann, sessionId: env.session.id, turnId: started.turn.id })).toMatchObject({
      changed: false,
    });
  });

  test("a cancel asked before the loop exists is applied the moment it does: the turn ends canceled, its end written", async () => {
    const generator = new ScriptedGenerator(answer("never seen"));
    const env = await freshEnv(generator);
    const run = generate(env.env, { caller: ann, sessionId: env.session.id, message: "go" });
    expect(run.cancel("stop")).toBe(true);

    const out = await run;

    expect(out.turn.state).toBe(SessionTurnState.Canceled);
    expect(out.turn.causeCode).toBe("canceled_by_user");
    expect(await env.uow.turns.inFlight(env.session.id)).toBe(false);
  });

  test("a cancel asked from another process reaches the running turn at its next check and it ends canceled", async () => {
    const { running, other, session } = await twoProcesses(new SlowGenerator(400, answer("too late")));
    const run = generate(running, { caller: ann, sessionId: session.id, message: "go" });
    const finished = Promise.resolve(run);

    await until(async () => (await currentState(other, session.id)) === SessionTurnState.Running);
    const turn = (await other.uow.turns.current(session.id))!;
    await other.uow.commit();
    const asked = await requestCancel(other, { caller: ann, sessionId: session.id, turnId: turn.id, reason: "stop it" });
    await other.uow.commit();
    expect(asked).toMatchObject({ changed: true, cancelling: true });

    const out = await finished;
    expect(out.turn).toMatchObject({ state: SessionTurnState.Canceled, cancelReason: "stop it" });
    expect(out.turn.causeCode).toBe("canceled_by_user");
  });
});

describe("recovery: a turn whose process is gone", () => {
  test("the sweep closes a silent running turn failed, answers its open call, and the session continues from a whole history", async () => {
    const env = await freshEnv(new ScriptedGenerator(answer("back again")));
    const turn = await crashedTurn(env, { lastEventAt: minutes(-10) });

    const swept = await recoverStaleTurns(env.env, { idleForSeconds: 300 });

    expect(swept).toMatchObject({ recovered: [turn.id], closedCalls: 1 });
    const closed = (await env.uow.turns.get(turn.id))!;
    expect(closed).toMatchObject({ state: SessionTurnState.Failed, causeCode: "worker_lost" });
    const stored = await env.uow.messages.ofTurns([turn.id]);
    const results = stored.flatMap((row) => row.message.content).filter((part) => part.kind === "tool_result");
    expect(results).toHaveLength(1);
    expect(await env.uow.turns.inFlight(env.session.id)).toBe(false);
  });

  test.each([
    ["a worker that is gone", (id: string) => id === "dead-worker", true],
    ["a worker that is not known to be gone", () => false, false],
  ])("a turn that beat a moment ago, held by %s", async (_name, workerGone, closes) => {
    const env = await freshEnv(new ScriptedGenerator(answer("x")));
    const turn = await crashedTurn(env, { lastEventAt: START });
    await env.uow.turns.markCancel(turn.id, START, "stop");
    await env.uow.commit();

    const swept = await recoverStaleTurns(env.env, { idleForSeconds: 300, workerGone });

    expect(swept.recovered).toEqual(closes ? [turn.id] : []);
    expect((await env.uow.turns.get(turn.id))!.state).toBe(closes ? SessionTurnState.Canceled : SessionTurnState.Running);
  });

  test("a failed turn that ended mid-batch does not block the next message: the model sees error results for the open calls", async () => {
    const generator = new ScriptedGenerator(answer("carrying on"));
    const env = await freshEnv(generator);
    const turn = await seedTurn(env.uow, env.session, env.timeline, 0, { state: SessionTurnState.Failed, causeCode: "connection_lost" });
    const ids = ["call_a", "call_b", "call_c"];
    const asking = AiMessageSchema.parse({
      id: "m-batch",
      role: AiRole.ASSISTANT,
      content: ids.map((toolUseId) => ({ kind: "tool_use", toolUseId, name: "note", input: {} })),
    });
    await env.uow.messages.append(sessionMessageOf(turn.id, 0, aiMessageFromText(AiRole.USER, "first", { id: "m-first" })));
    await env.uow.messages.append(sessionMessageOf(turn.id, 1, asking));
    await env.uow.commit();

    const out = await generate(env.env, { caller: ann, sessionId: env.session.id, message: "go on" });

    expect(out.turn.state).toBe(SessionTurnState.FinalAnswer);
    const seen = JSON.stringify(generator.requests[0]?.messages);
    for (const id of ids) {
      expect(seen).toContain(id);
    }
    expect(seen).toContain(TURN_ENDED_OPEN_CALL_REASON);
    expect(await env.uow.messages.ofTurns([turn.id])).toHaveLength(2);
  });

  test("a message queued behind a turn of a gone worker becomes the next turn once the sweep closes it", async () => {
    const env = await freshEnv(new ScriptedGenerator(answer("x")));
    const turn = await crashedTurn(env, { lastEventAt: START });
    const queued = await sendMessage(env.env, { caller: ann, sessionId: env.session.id, message: "after that" });
    await env.uow.commit();
    expect(queued.turn).toBeNull();

    await recoverStaleTurns(env.env, { idleForSeconds: 300, workerGone: (id) => id === "dead-worker" });

    expect((await env.uow.turns.get(turn.id))!.state).toBe(SessionTurnState.Failed);
    expect((await env.uow.turns.current(env.session.id))).toMatchObject({ state: SessionTurnState.Pending });
  });

  test("a turn that beat recently is left alone", async () => {
    const env = await freshEnv(new ScriptedGenerator(answer("x")));
    await crashedTurn(env, { lastEventAt: START });
    expect(await recoverStaleTurns(env.env, { idleForSeconds: 300 })).toMatchObject({ recovered: [], closedCalls: 0 });
  });

  test("the host's wall clock ends a held turn timed_out with its calls answered, and refuses one that is not held", async () => {
    const env = await freshEnv(new ScriptedGenerator(answer("x")));
    const turn = await crashedTurn(env, { lastEventAt: START });
    expect(await timeOutTurn(env.env, { turnId: turn.id, reason: "ran 3h" })).toBe(true);
    const closed = (await env.uow.turns.get(turn.id))!;
    expect(closed).toMatchObject({ state: SessionTurnState.TimedOut, causeCode: "budget_seconds" });
    expect(await timeOutTurn(env.env, { turnId: turn.id, reason: "again" })).toBe(false);
  });

  test("a cancel that was asked for a turn whose process then died stands: the sweep closes it canceled", async () => {
    const env = await freshEnv(new ScriptedGenerator(answer("x")));
    const turn = await crashedTurn(env, { lastEventAt: minutes(-10) });
    await env.uow.turns.markCancel(turn.id, minutes(-5), "enough");
    await env.uow.commit();
    await recoverStaleTurns(env.env, { idleForSeconds: 300 });
    expect(await env.uow.turns.get(turn.id)).toMatchObject({ state: SessionTurnState.Canceled, causeCode: "canceled_by_user" });
  });
});

describe("approvals: a turn waits for a person and an answer resumes it", () => {
  test("a call nobody here can approve suspends the turn; the answer makes it pending; executing it finishes the work", async () => {
    const { runtime, ran } = runtimeWithRuns();
    const generator = new ScriptedGenerator(toolCall("note", { input: { text: "hi" } }), answer("Saved."));
    const env = await freshEnv(generator, { tools: runtime, settings: { wait: { suspend: true } } });

    const first = await generate(env.env, { caller: ann, sessionId: env.session.id, message: "note it" });

    expect(first.response.status).toBe("suspended");
    expect(first.turn.state).toBe(SessionTurnState.AwaitingInput);
    expect(first.turn.suspension["turnStart"]).toBe(0);
    expect((await env.uow.sessions.get(env.session.id))!.state).toBe(SessionState.Suspended);
    expect(ran).toEqual([]);

    const askId = "approve:tu-1";
    const given = await answerTurn(env.env, {
      caller: ann,
      sessionId: env.session.id,
      turnId: first.turn.id,
      askId,
      approved: true,
    });
    await env.uow.commit();
    expect(given).toEqual({ held: false, requestId: null });
    expect((await env.uow.turns.get(first.turn.id))!.state).toBe(SessionTurnState.Pending);

    const resumed = await executeTurn(env.env, { turnId: first.turn.id, worker: "w2" });

    expect(resumed.turn).toMatchObject({ state: SessionTurnState.FinalAnswer, claimedBy: "w2" });
    expect(resumed.response.status).toBe("completed");
    expect(ran).toEqual(["note:hi"]);
    expect((await env.uow.sessions.get(env.session.id))!.state).toBe(SessionState.Active);
    await expect(
      answerTurn(env.env, { caller: ann, sessionId: env.session.id, turnId: first.turn.id, askId, approved: true }),
    ).rejects.toMatchObject({ code: "not_awaiting" });
  });

  test("a turn that holds the call (nothing suspends) takes the answer another process gives, through the store", async () => {
    const { runtime, ran } = runtimeWithRuns();
    const generator = new ScriptedGenerator(toolCall("note", { input: { text: "hi" } }), answer("Saved."));
    const { running, other, session } = await twoProcesses(generator, { tools: runtime });
    const finished = Promise.resolve(generate(running, { caller: ann, sessionId: session.id, message: "note it" }));

    await until(async () => (await currentState(other, session.id)) === SessionTurnState.AwaitingApproval);
    const turn = (await other.uow.turns.current(session.id))!;
    await other.uow.commit();
    const given = await answerTurn(other, {
      caller: ann,
      sessionId: session.id,
      turnId: turn.id,
      askId: "approve:tu-1",
      approved: true,
    });
    await other.uow.commit();
    expect(given.held).toBe(true);
    const again = await answerTurn(other, {
      caller: ann,
      sessionId: session.id,
      turnId: turn.id,
      askId: "approve:tu-1",
      approved: true,
    });
    await other.uow.commit();
    expect(again.requestId).toBe(given.requestId);

    const out = await finished;
    expect(out.response.status).toBe("completed");
    expect(out.turn.state).toBe(SessionTurnState.FinalAnswer);
    expect(ran).toEqual(["note:hi"]);
  });

  test("an expired suspended turn resumes via expireWaitingTurns and proceeds instead of stopping", async () => {
    const { runtime, ran } = runtimeWithRuns();
    const generator = new ScriptedGenerator(toolCall("note", { input: { text: "hi" } }), answer("Proceeding without writing."));
    const env = await freshEnv(generator, { tools: runtime, settings: { wait: { suspend: true, deadlineSeconds: 10 } } });

    const first = await generate(env.env, { caller: ann, sessionId: env.session.id, message: "note it" });
    expect(first.turn.state).toBe(SessionTurnState.AwaitingInput);

    env.clock.advance(15);
    const swept = await expireWaitingTurns(env.env);
    await env.uow.commit();
    expect(swept.resolved).toEqual([first.turn.id]);

    const resumed = await executeTurn(env.env, { turnId: first.turn.id, worker: "w2" });
    expect(resumed.turn.state).toBe(SessionTurnState.FinalAnswer);
    expect(resumed.response.status).toBe("completed");
    expect(ran).toEqual([]);
  });
});
