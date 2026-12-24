import { describe, expect, test } from "bun:test";

import { AiToolCallSchema, AiToolCallState } from "@agent-harness/agent/tools/Call";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { AiRole, AiMessageSchema, aiMessageFromText, aiMessageToolResults } from "@agent-harness/core/Messages";
import { SessionTurnState, sessionMessageOf, sessionToolCallOf } from "@agent-harness/sessions/records/index";
import { StoppedIterating, failed } from "@agent-harness/sessions/services/TurnAbandon";
import { generate } from "@agent-harness/sessions/services/SessionGeneration";
import { newTurnRequest, turnRequestStored } from "@agent-harness/sessions/services/TurnRunner";
import { TurnEvents } from "@agent-harness/sessions/TurnEvents";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { START, ann, freshEnv, seedTurn } from "./ServicesCSupport";

type Env = Awaited<ReturnType<typeof freshEnv>>;

async function turnWithCalls(env: Env, count: number) {
  const { uow, session, timeline } = env;
  const turn = await seedTurn(uow, session, timeline, 1, {
    state: SessionTurnState.Running,
    claimedBy: null,
    startedAt: START,
    lastEventAt: START,
    request: turnRequestStored(newTurnRequest({ caller: ann, message: "go" })),
  });
  await uow.messages.append(sessionMessageOf(turn.id, 0, aiMessageFromText(AiRole.USER, "go", { id: "m-user" })));
  if (count > 0) {
    const ids = Array.from({ length: count }, (_, index) => `tu-${index}`);
    const asking = AiMessageSchema.parse({
      id: "m-asking",
      role: AiRole.ASSISTANT,
      content: ids.map((toolUseId) => ({ kind: "tool_use", toolUseId, name: "note", input: { text: "hi" } })),
    });
    await uow.messages.append(sessionMessageOf(turn.id, 1, asking));
    for (const [index, toolUseId] of ids.entries()) {
      const call = AiToolCallSchema.parse({
        callId: `call-${index}`,
        toolUseId,
        step: 0,
        name: "note",
        state: AiToolCallState.Running,
        sourceMessageId: "m-asking",
        sourceContentIndex: index,
      });
      await uow.toolCalls.add(sessionToolCallOf(turn.id, call));
    }
  }
  await uow.commit();
  return turn;
}

async function abandonWith(env: Env, turnId: string, error: unknown): Promise<void> {
  const turn = await env.uow.turns.get(turnId);
  const events = new TurnEvents(env.session, turn!, { caller: ann, now: () => START });
  await failed(env.env, error, { turnId, journal: null, events, holder: null, spanId: null, tracer: null });
}

const ABANDONS = [
  { name: "a failure", error: new Error("the provider broke"), state: SessionTurnState.Failed, code: AiErrorCode.Failed },
  { name: "a cancellation", error: new StoppedIterating(), state: SessionTurnState.Canceled, code: AiErrorCode.Canceled },
] as const;

describe("abandon closes the open tool calls in the unit of the turn's end", () => {
  test.each(ABANDONS)("after $name the next turn continues: the history has no open call", async ({ error }) => {
    const generator = new ScriptedGenerator(answer("carrying on"));
    const env = await freshEnv(generator);
    const turn = await turnWithCalls(env, 3);
    await abandonWith(env, turn.id, error);

    const out = await generate(env.env, { caller: ann, sessionId: env.session.id, message: "go on" });

    expect(out.turn.state).toBe(SessionTurnState.FinalAnswer);
    expect(JSON.stringify(generator.requests[0]?.messages)).not.toContain("context_has_open_calls");
  });

  test.each(ABANDONS)("$name in a batch of 3 open calls closes each call with an error result", async ({ error, state, code }) => {
    const env = await freshEnv(new ScriptedGenerator(answer("never")));
    const turn = await turnWithCalls(env, 3);

    await abandonWith(env, turn.id, error);

    const stored = await env.uow.messages.ofTurns([turn.id]);
    const results = aiMessageToolResults(stored.find((item) => item.message.role === AiRole.TOOL)!.message);
    expect(results.map((result) => [result.toolUseId, result.isError])).toEqual([
      ["tu-0", true],
      ["tu-1", true],
      ["tu-2", true],
    ]);
    const rows = await env.uow.toolCalls.ofTurn(turn.id);
    expect(rows.map((row) => row.state)).toEqual([AiToolCallState.Failed, AiToolCallState.Failed, AiToolCallState.Failed]);
    expect(rows[0]!.call.error?.code).toBe(code);
    expect(await env.uow.turns.stateOf(turn.id)).toBe(state);
  });

  test("a turn with no open call gets no extra message", async () => {
    const env = await freshEnv(new ScriptedGenerator(answer("never")));
    const turn = await turnWithCalls(env, 0);
    const before = await env.uow.messages.count(turn.id);

    await abandonWith(env, turn.id, new Error("the provider broke"));

    expect(await env.uow.messages.count(turn.id)).toBe(before);
    expect(await env.uow.turns.stateOf(turn.id)).toBe(SessionTurnState.Failed);
  });
});
