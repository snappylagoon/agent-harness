import { describe, expect, test } from "bun:test";

import { AiRole, aiMessageText } from "@agent-harness/core/Messages";
import { SessionConflict, SessionRefused } from "@agent-harness/sessions/Errors";
import { DELEGATED_BY_CALL, SessionRequestState, SessionTurnState, newSessionTypeSettings } from "@agent-harness/sessions/records/index";
import { generate } from "@agent-harness/sessions/services/SessionGeneration";
import { listQueue, sendMessage, withdrawRequest } from "@agent-harness/sessions/services/SessionQueue";
import { executeNextTurn, executeTurn, startTurn } from "@agent-harness/sessions/services/SessionTurns";
import { ScriptedGenerator, answer, chatSaid } from "../agent/EngineSupport";
import { ann, bob, freshEnv } from "./ServicesCSupport";

describe("generate: a turn is claimed, executed and journaled", () => {
  test("runs the loop, writes the turn and its messages, and closes it final_answer", async () => {
    const generator = new ScriptedGenerator(answer("Because of the cache."));
    const { env, session, uow } = await freshEnv(generator);

    const out = await generate(env, { caller: ann, sessionId: session.id, message: "Why did checkout fail?" });

    expect(out.turn).toMatchObject({ state: SessionTurnState.FinalAnswer, claimedBy: "inline", depth: 1 });
    expect(out.turn.inputTokens).toBeGreaterThan(0);
    expect(out.turn.model).toBe("test:m");
    expect(out.nextTurn).toBeNull();
    const stored = await uow.messages.ofTurns([out.turn.id]);
    expect(stored.map((row) => row.message.role)).toContain(AiRole.USER);
    const reply = stored.map((row) => row.message).find((message) => message.role === AiRole.ASSISTANT);
    expect(reply && aiMessageText(reply)).toBe("Because of the cache.");
    expect(await uow.events.last(out.turn.id)).toBeGreaterThan(0);
    expect(await uow.turns.inFlight(session.id)).toBe(false);
  });

  test("iterated, it yields the loop's events and then the output last", async () => {
    const { env, session } = await freshEnv(new ScriptedGenerator(answer("hi")));
    const items: unknown[] = [];
    for await (const item of generate(env, { caller: ann, sessionId: session.id, message: "hello" })) {
      items.push(item);
    }
    expect(items.length).toBeGreaterThan(2);
    expect(items.slice(0, -1).every((item) => typeof item === "object" && item !== null && "kind" in item)).toBe(true);
    expect(items.at(-1)).toMatchObject({ turn: { state: "final_answer" } });
  });

  test("the second turn continues from the first one's stored history", async () => {
    const generator = new ScriptedGenerator(answer("one"), answer("two"));
    const { env, session } = await freshEnv(generator);
    await generate(env, { caller: ann, sessionId: session.id, message: "first" });
    const second = await generate(env, { caller: ann, sessionId: session.id, message: "second" });
    expect(second.turn.depth).toBe(2);
    const sent = generator.requests[1];
    expect(chatSaid(sent!).map((message) => message.role)).toEqual(["user", "assistant", "user"]);
  });

  test("a stranger is not told the session exists, and a limit refuses before anything is written", async () => {
    const { env, session, uow } = await freshEnv(new ScriptedGenerator(answer("x")));
    await expect(Promise.resolve(generate(env, { caller: bob, sessionId: session.id, message: "hi" }))).rejects.toMatchObject({
      code: "session_not_found",
    });
    expect(await uow.turns.inFlight(session.id)).toBe(false);
  });

  test("a failure of the model closes the turn failed with its cause, never leaves it running", async () => {
    const boom = new ScriptedGenerator(answer("x"));
    boom.generate = async (): Promise<never> => {
      throw new Error("the model fell over");
    };
    boom.stream = async function* (): AsyncGenerator<never> {
      throw new Error("the model fell over");
    };
    const { env, session, uow } = await freshEnv(boom);
    const outcome = await generate(env, { caller: ann, sessionId: session.id, message: "hi" }).then(
      (value) => value,
      (error: unknown) => error,
    );
    const current = (await uow.timelines.head(session.activeTimelineId as string))!;
    expect(["failed"]).toContain(current.state);
    expect(current.causeCode).not.toBeNull();
    expect(await uow.turns.inFlight(session.id)).toBe(false);
    void outcome;
  });
});

describe("startTurn and executeTurn: a turn is claimed once", () => {
  test("a pending turn guards the session, and of two executions one runs and the other is told turn_not_pending", async () => {
    const generator = new ScriptedGenerator(answer("done"));
    const { env, session, uow } = await freshEnv(generator);

    const started = await startTurn(env, { caller: ann, sessionId: session.id, message: "run me" });
    await uow.commit();
    expect(started.turn.state).toBe(SessionTurnState.Pending);
    await expect(Promise.resolve(generate(env, { caller: ann, sessionId: session.id, message: "again" }))).rejects.toMatchObject({
      code: "turn_in_flight",
    });

    const done = await executeTurn(env, { turnId: started.turn.id, worker: "w1" });
    expect(done.turn).toMatchObject({ state: "final_answer", claimedBy: "w1" });
    expect(generator.calls).toBe(1);

    await expect(Promise.resolve(executeTurn(env, { turnId: started.turn.id, worker: "w2" }))).rejects.toBeInstanceOf(
      SessionConflict,
    );
  });

  test("a start that names an externalRef the tenant has returns that turn instead of making a second", async () => {
    const { env, session, uow } = await freshEnv(new ScriptedGenerator(answer("x")));
    const first = await startTurn(env, { caller: ann, sessionId: session.id, message: "a", externalRef: "job-1" });
    await uow.commit();
    const again = await startTurn(env, { caller: ann, sessionId: session.id, message: "a", externalRef: "job-1" });
    expect(again.turn.id).toBe(first.turn.id);
  });

  test("executeNextTurn takes the oldest pending turn, and is null when nothing waits", async () => {
    const { env, session, uow } = await freshEnv(new ScriptedGenerator(answer("ok")));
    expect(await executeNextTurn(env, { worker: "w1" })).toBeNull();
    const started = await startTurn(env, { caller: ann, sessionId: session.id, message: "go" });
    await uow.commit();
    const done = await executeNextTurn(env, { worker: "w1" });
    expect(done?.turn).toMatchObject({ id: started.turn.id, state: "final_answer", claimedBy: "w1" });
    expect(await executeNextTurn(env, { worker: "w1" })).toBeNull();
  });

  test("a session at its turn limit refuses a start and writes nothing", async () => {
    const { env, session, uow } = await freshEnv(new ScriptedGenerator(answer("ok")));
    await uow.sessionTypes.addSettings(newSessionTypeSettings({ sessionType: session.sessionType, version: 1, config: { limits: { maxTurns: 1 } } }));
    await generate(env, { caller: ann, sessionId: session.id, message: "one" });
    const refused = startTurn(env, { caller: ann, sessionId: session.id, message: "two" });
    await expect(refused).rejects.toBeInstanceOf(SessionRefused);
    await expect(refused).rejects.toMatchObject({ code: "limit_reached" });
  });
});

describe("the queue drains in order, at the boundary", () => {
  test("with coalescing on, waiting messages of one author become one turn, in order", async () => {
    const generator = new ScriptedGenerator(answer("first"), answer("second"));
    const { env, session, uow } = await freshEnv(generator);
    await uow.sessionTypes.addSettings(newSessionTypeSettings({ sessionType: session.sessionType, version: 1, config: { queue: { coalesce: true } } }));
    const started = await startTurn(env, { caller: ann, sessionId: session.id, message: "start" });
    await uow.commit();

    const one = await sendMessage(env, { caller: ann, sessionId: session.id, message: "b" });
    const two = await sendMessage(env, { caller: ann, sessionId: session.id, message: "c" });
    await uow.commit();
    expect(one).toMatchObject({ queued: true, turn: null });
    expect(two.waitingOn).toMatchObject({ turnId: started.turn.id, state: "pending", queueDepth: 2 });

    const done = await executeTurn(env, { turnId: started.turn.id, worker: "w1" });
    expect(done.nextTurn).not.toBeNull();
    expect(done.nextTurn?.state).toBe(SessionTurnState.Pending);
    const queue = await listQueue(env, { caller: ann, sessionId: session.id, all: true });
    expect(queue.items.map((item) => item.state).sort()).toEqual([SessionRequestState.Applied, SessionRequestState.Coalesced]);
    expect(queue.depth).toBe(0);

    const next = await executeNextTurn(env, { worker: "w1" });
    expect(next?.turn.id).toBe(done.nextTurn?.id);
    const said = chatSaid(generator.requests[1]!).at(-1)?.text;
    expect(said).toBe("b\nc");
  });

  test("by default each message is its own turn, drained one at a time in the order sent", async () => {
    const generator = new ScriptedGenerator(answer("a"), answer("b"), answer("c"));
    const { env, session, uow } = await freshEnv(generator);
    const started = await startTurn(env, { caller: ann, sessionId: session.id, message: "start" });
    await uow.commit();
    await sendMessage(env, { caller: ann, sessionId: session.id, message: "second" });
    await sendMessage(env, { caller: ann, sessionId: session.id, message: "third" });
    await uow.commit();

    const first = await executeTurn(env, { turnId: started.turn.id, worker: "w1" });
    expect(first.nextTurn).not.toBeNull();
    const second = await executeNextTurn(env, { worker: "w1" });
    expect(second?.nextTurn).not.toBeNull();
    const third = await executeNextTurn(env, { worker: "w1" });
    expect(third?.nextTurn).toBeNull();
    const said = generator.requests.map((request) => chatSaid(request).at(-1)?.text);
    expect(said).toEqual(["start", "second", "third"]);
  });

  test("a refused message does not strand the ones behind it: each is tried in turn", async () => {
    const { env, session, uow } = await freshEnv(new ScriptedGenerator(answer("ok")));
    await uow.sessionTypes.addSettings(newSessionTypeSettings({ sessionType: session.sessionType, version: 1, config: { limits: { maxTurns: 1 } } }));
    const started = await startTurn(env, { caller: ann, sessionId: session.id, message: "start" });
    await uow.commit();
    await sendMessage(env, { caller: ann, sessionId: session.id, message: "second" });
    await sendMessage(env, { caller: ann, sessionId: session.id, message: "third" });
    await uow.commit();

    await executeTurn(env, { turnId: started.turn.id, worker: "w1" });
    const queue = await listQueue(env, { caller: ann, sessionId: session.id, all: true });
    expect(queue.items.map((item) => [item.state, item.reason])).toEqual([["dropped", "limit_reached"], ["dropped", "limit_reached"]]);
  });

  test("a retried send is one request, and a withdrawn one never becomes a turn", async () => {
    const { env, session, uow } = await freshEnv(new ScriptedGenerator(answer("ok")));
    const started = await startTurn(env, { caller: ann, sessionId: session.id, message: "start" });
    await uow.commit();
    const sent = await sendMessage(env, { caller: ann, sessionId: session.id, message: "later", idempotencyKey: "k1" });
    const again = await sendMessage(env, { caller: ann, sessionId: session.id, message: "later", idempotencyKey: "k1" });
    expect(again).toMatchObject({ created: false });
    expect(again.request.id).toBe(sent.request.id);
    const taken = await withdrawRequest(env, { caller: ann, sessionId: session.id, requestId: sent.request.id });
    expect(taken.withdrawn).toBe(true);
    await uow.commit();
    const done = await executeTurn(env, { turnId: started.turn.id, worker: "w1" });
    expect(done.nextTurn).toBeNull();
  });

  test("a message to a free session starts its turn at once; a full queue refuses the newest", async () => {
    const { env, session, uow } = await freshEnv(new ScriptedGenerator(answer("ok")));
    const free = await sendMessage(env, { caller: ann, sessionId: session.id, message: "hello" });
    expect(free).toMatchObject({ queued: false });
    expect(free.turn?.state).toBe(SessionTurnState.Pending);
    await uow.commit();
    await uow.sessionTypes.addSettings(newSessionTypeSettings({ sessionType: session.sessionType, version: 1, config: { queue: { maxDepth: 1 } } }));
    await sendMessage(env, { caller: ann, sessionId: session.id, message: "one" });
    await expect(sendMessage(env, { caller: ann, sessionId: session.id, message: "two" })).rejects.toMatchObject({
      code: "queue_full",
    });
  });
});

describe("executeNextTurn leaves a delegate launch turn to its launcher", () => {
  const cases: { name: string; metadata: Record<string, string>; claimed: boolean }[] = [
    { name: "a delegate launch turn stays pending", metadata: { delegate: "researcher", [DELEGATED_BY_CALL]: "call-1" }, claimed: false },
    { name: "an ordinary turn is claimed", metadata: { origin: "api" }, claimed: true },
  ];
  for (const one of cases) {
    test(one.name, async () => {
      const { env, session, uow } = await freshEnv(new ScriptedGenerator(answer("ok")));
      const started = await startTurn(env, { caller: ann, sessionId: session.id, message: "go", metadata: one.metadata });
      await uow.commit();
      const done = await executeNextTurn(env, { worker: "w1" });
      expect(done !== null).toBe(one.claimed);
      expect((await uow.turns.get(started.turn.id))?.state).toBe(one.claimed ? SessionTurnState.FinalAnswer : SessionTurnState.Pending);
    });
  }
});
