import { afterAll, describe, expect, test } from "bun:test";

import { EventType } from "@agent-harness/event-bus";
import { ManualClock } from "@agent-harness/core/Clock";
import { SessionTurnState, TurnActionKind } from "@agent-harness/sessions/records/index";
import { requestCancel } from "@agent-harness/sessions/services/SessionCancel";
import { steerMessage } from "@agent-harness/sessions/services/SessionQueue";
import { createSessionEnv, type SessionEnv } from "@agent-harness/sessions/services/Support";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { seedSession, seedTurn, START } from "../db/support";
import { openTestStore, type TestStore } from "../event-bus/StoreSupport";
import { ann, sourceOf } from "./ServicesCSupport";

const store: TestStore = await openTestStore();
afterAll(async () => await store.close());

async function eventsOf(type: string, turnId: string): Promise<Record<string, unknown>[]> {
  const fresh = await store.storage.unitOfWork();
  try {
    const log = (fresh as unknown as { eventLog: { read(a: number, l: number): Promise<{ type: string; data: Record<string, unknown> }[]> } }).eventLog;
    return (await log.read(0, 10000)).filter((event) => event.type === type && event.data["turn_id"] === turnId).map((event) => event.data);
  } finally {
    await fresh.commit();
  }
}

/** A session owned by ann with one turn in `state`, and the services' environment over the store. */
async function seeded(state: SessionTurnState): Promise<{ env: SessionEnv; sessionId: string; turnId: string }> {
  const uow = await store.storage.unitOfWork();
  const clock = new ManualClock(START);
  const s = await seedSession(uow, { ownerId: "ann" });
  const turn = await seedTurn(uow, s.session, s.timeline, 0, { state });
  await uow.commit();
  const env = createSessionEnv({ uow: await store.storage.unitOfWork(), clock, agents: sourceOf(new ScriptedGenerator(answer("ok"))), heartbeatSeconds: 0 });
  return { env, sessionId: s.session.id, turnId: turn.id };
}

async function cancelRows(env: SessionEnv, turnId: string) {
  return await env.uow.turnActions.latest(turnId, TurnActionKind.Cancel);
}

describe("a cancel (pending, waiting: closed at once; running: marked; terminal: nothing)", () => {
  test.each([
    { state: SessionTurnState.Pending, changed: true, event: EventType.TurnCancelled },
    { state: SessionTurnState.AwaitingInput, changed: true, event: EventType.TurnCancelled },
    { state: SessionTurnState.AwaitingTool, changed: true, event: EventType.TurnCancelled },
    { state: SessionTurnState.Running, changed: true, event: EventType.TurnCancelRequested },
    { state: SessionTurnState.AwaitingApproval, changed: true, event: EventType.TurnCancelRequested },
    { state: SessionTurnState.FinalAnswer, changed: false, event: null },
  ])("in $state records one action with the caller: changed $changed", async ({ state, changed, event }) => {
    const { env, sessionId, turnId } = await seeded(state);
    const out = await requestCancel(env, { caller: ann, sessionId, turnId, reason: "stop" });
    const row = await cancelRows(env, turnId);
    await env.uow.commit();
    expect(out.changed).toBe(changed);
    if (event === null) {
      expect(row).toBeNull();
      return;
    }
    expect(row).toMatchObject({ actorId: "ann", actorKind: "person", reason: "stop" });
    expect(await eventsOf(event, turnId)).toEqual([expect.objectContaining({ actor_id: "ann", actor_kind: "person" })]);
  });

  test("a second cancel records nothing", async () => {
    const { env, sessionId, turnId } = await seeded(SessionTurnState.Running);
    await requestCancel(env, { caller: ann, sessionId, turnId });
    const first = await cancelRows(env, turnId);
    await requestCancel(env, { caller: ann, sessionId, turnId });
    expect((await cancelRows(env, turnId))?.id).toBe(first?.id);
    await env.uow.commit();
    expect(await eventsOf(EventType.TurnCancelRequested, turnId)).toHaveLength(1);
  });

  test("turn.cancelled carries the actor of the cancel and null for a system cancel", async () => {
    const person = await seeded(SessionTurnState.Pending);
    await requestCancel(person.env, { caller: ann, sessionId: person.sessionId, turnId: person.turnId, actor: { id: "bob", kind: "person" } });
    await person.env.uow.commit();
    expect((await eventsOf(EventType.TurnCancelled, person.turnId))[0]).toMatchObject({ actor_id: "bob", actor_kind: "person" });

    const system = await seeded(SessionTurnState.Pending);
    await requestCancel(system.env, { caller: ann, sessionId: system.sessionId, turnId: system.turnId, by: "system" });
    expect(await cancelRows(system.env, system.turnId)).toBeNull();
    await system.env.uow.commit();
    expect((await eventsOf(EventType.TurnCancelled, system.turnId))[0]).toMatchObject({ actor_id: null, actor_kind: null });
  });
});

describe("a steer", () => {
  test("records the author and emits turn.steered", async () => {
    const { env, sessionId, turnId } = await seeded(SessionTurnState.Running);
    const out = await steerMessage(env, { caller: ann, sessionId, message: "also this" });
    const row = await env.uow.turnActions.latest(turnId, TurnActionKind.Steer);
    await env.uow.commit();
    expect(row).toMatchObject({ actorId: "ann", actorKind: "person", requestId: out.request.id });
    expect(await eventsOf(EventType.TurnSteered, turnId)).toEqual([
      expect.objectContaining({ session_id: sessionId, turn_id: turnId, request_id: out.request.id, actor_id: "ann", actor_kind: "person" }),
    ]);
  });
});
