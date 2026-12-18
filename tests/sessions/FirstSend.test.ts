import { describe, expect, test } from "bun:test";

import { AiRole, aiMessageFromText, aiMessageText } from "@agent-harness/core/Messages";
import { SessionTurnState } from "@agent-harness/sessions/records/index";
import { sendMessage } from "@agent-harness/sessions/services/SessionQueue";
import { executeTurn } from "@agent-harness/sessions/services/SessionTurns";
import { getTranscript } from "@agent-harness/sessions/services/SessionReads";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { ann, freshEnv } from "./ServicesCSupport";

// The first message of a new session (the send behind the app's optimistic first turn): once `turns.start` returns, the turn and the user's message are
// readable by the very next transcript read, under the ids the client chose (`external_ref`, the message `id`), and sending it again is the same turn.

describe("the first send, read back at once", () => {
  test("the next transcript read holds the turn under the client's ref; its user message is on the request, not yet a message row", async () => {
    const { env, session, uow } = await freshEnv(new ScriptedGenerator(answer("x")));
    const message = aiMessageFromText(AiRole.USER, "hello", { id: "client-message-1" });
    const sent = await sendMessage(env, { caller: ann, sessionId: session.id, message, externalRef: "first-ref-1" });
    await uow.commit();
    expect(sent.turn?.state).toBe(SessionTurnState.Pending);

    const read = await getTranscript(env, { caller: ann, sessionId: session.id });
    expect(read.items).toHaveLength(1);
    const [item] = read.items;
    expect(item!.turn).toMatchObject({ id: sent.turn!.id, externalRef: "first-ref-1", state: SessionTurnState.Pending });
    // the message row is written when the run begins (SessionJournal): until then the thread read has the turn and no user message, and the text is on its request
    expect(item!.messages).toEqual([]);
    const asked = item!.turn.request["message"] as { id: string };
    expect(asked.id).toBe("client-message-1");
  });

  test("when the run has begun, the user message row keeps the client's message id", async () => {
    const { env, session, uow } = await freshEnv(new ScriptedGenerator(answer("x")));
    const message = aiMessageFromText(AiRole.USER, "hello", { id: "client-message-2" });
    const sent = await sendMessage(env, { caller: ann, sessionId: session.id, message, externalRef: "first-ref-3" });
    await uow.commit();
    await executeTurn(env, { turnId: sent.turn!.id, worker: "w1" });
    const [item] = (await getTranscript(env, { caller: ann, sessionId: session.id })).items;
    expect(item!.turn.externalRef).toBe("first-ref-3");
    expect(item!.messages.map((stored) => [stored.id, aiMessageText(stored.message)]).slice(0, 1)).toEqual([["client-message-2", "hello"]]);
  });

  test("the same ref sent again is the same turn, not a second one", async () => {
    const { env, session, uow } = await freshEnv(new ScriptedGenerator(answer("x")));
    const first = await sendMessage(env, { caller: ann, sessionId: session.id, message: "hello", externalRef: "first-ref-2" });
    await uow.commit();
    const again = await sendMessage(env, { caller: ann, sessionId: session.id, message: "hello", externalRef: "first-ref-2", idempotencyKey: "k1" });
    await uow.commit();
    expect(again.turn?.id ?? first.turn?.id).toBe(first.turn?.id);
    expect((await getTranscript(env, { caller: ann, sessionId: session.id })).items).toHaveLength(1);
  });
});
