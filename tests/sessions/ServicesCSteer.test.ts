import { describe, expect, test } from "bun:test";

import { SessionRequestDisposition, SessionRequestState, SessionState, SessionTurnState } from "@agent-harness/sessions/records/index";
import { generate } from "@agent-harness/sessions/services/SessionGeneration";
import { sendMessage, steerMessage } from "@agent-harness/sessions/services/SessionQueue";
import { executeTurn } from "@agent-harness/sessions/services/SessionTurns";
import { runtimeWithRuns } from "../agent/harnessSupport";
import { ScriptedGenerator, answer, toolCall } from "../agent/EngineSupport";
import { ann, freshEnv } from "./ServicesCSupport";

describe("steer", () => {
  test("a steer that finds no turn running is a message: the next turn's", async () => {
    const { env, session, uow } = await freshEnv(new ScriptedGenerator(answer("ok")));
    const out = await steerMessage(env, { caller: ann, sessionId: session.id, message: "by the way" });
    expect(out.request.kind).toBe("message");
    expect(out.turn?.state).toBe(SessionTurnState.Pending);
    await uow.commit();
  });

  test("with whenIdle=refuse it is refused instead (not_running)", async () => {
    const { env, session } = await freshEnv(new ScriptedGenerator(answer("ok")));
    await expect(
      steerMessage(env, { caller: ann, sessionId: session.id, message: "now", whenIdle: "refuse" }),
    ).rejects.toMatchObject({ code: "not_running" });
  });

  test("a redirect of a turn that waits for a person answers it: the turn is pending with the redirect, and goes on from it", async () => {
    const { runtime, ran } = runtimeWithRuns();
    const generator = new ScriptedGenerator(toolCall("note", { input: { text: "hi" } }), answer("Instead, here is the other thing."));
    const { env, session, uow } = await freshEnv(generator, { tools: runtime, settings: { wait: { suspend: true } } });
    const first = await generate(env, { caller: ann, sessionId: session.id, message: "note it" });
    expect(first.turn.state).toBe(SessionTurnState.AwaitingInput);

    const steered = await steerMessage(env, {
      caller: ann,
      sessionId: session.id,
      message: "no, do the other thing",
      mode: SessionRequestDisposition.Redirect,
      reason: "changed my mind",
    });
    await uow.commit();

    expect(steered.request).toMatchObject({ state: SessionRequestState.Applied, appliedToTurnId: first.turn.id });
    expect((await uow.sessions.get(session.id))!.state).toBe(SessionState.Active);
    expect((await uow.turns.get(first.turn.id))!.state).toBe(SessionTurnState.Pending);

    const resumed = await executeTurn(env, { turnId: first.turn.id, worker: "w2" });
    expect(resumed.turn.state).toBe(SessionTurnState.FinalAnswer);
    // the call that was waiting for a yes never ran
    expect(ran).toEqual([]);
  });

  test("a message sent while a turn is suspended waits; it is the next turn's once the turn ends", async () => {
    const { runtime } = runtimeWithRuns();
    const generator = new ScriptedGenerator(toolCall("note", { input: { text: "hi" } }), answer("a"), answer("b"));
    const { env, session, uow } = await freshEnv(generator, { tools: runtime, settings: { wait: { suspend: true } } });
    const first = await generate(env, { caller: ann, sessionId: session.id, message: "note it" });
    const sent = await sendMessage(env, { caller: ann, sessionId: session.id, message: "and then?" });
    expect(sent).toMatchObject({ queued: true });
    expect(sent.waitingOn).toMatchObject({ turnId: first.turn.id, state: "awaiting_input" });
  });
});
