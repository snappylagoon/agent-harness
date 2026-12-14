import { afterAll, describe, expect, test } from "bun:test";

import { EventType } from "../../packages/event-bus/src";
import { newSessionTurnAction, SessionTurnState, TurnActionKind } from "@agent-harness/sessions";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";
import { seedSession, seedTurn, START } from "../db/support";
import { openTestStore, type TestStore } from "../event-bus/StoreSupport";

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

async function seeded(state: SessionTurnState): Promise<{ uow: ISessionUnitOfWork; sessionId: string; turnId: string }> {
  const uow = await store.storage.unitOfWork();
  const s = await seedSession(uow);
  const turn = await seedTurn(uow, s.session, s.timeline, 0, { state });
  return { uow, sessionId: s.session.id, turnId: turn.id };
}

describe("turn_actions", () => {
  test("append then latest returns the newest row of the kind, and none for another kind", async () => {
    const { uow, sessionId, turnId } = await seeded(SessionTurnState.Pending);
    const first = newSessionTurnAction({ sessionId, turnId, kind: TurnActionKind.Steer, actorId: "a", actorKind: "person", at: new Date(START.getTime()) });
    const second = newSessionTurnAction({ sessionId, turnId, kind: TurnActionKind.Steer, actorId: "b", actorKind: "agent", at: new Date(START.getTime() + 1000) });
    await uow.turnActions.append(first);
    await uow.turnActions.append(second);
    expect((await uow.turnActions.latest(turnId, TurnActionKind.Steer))?.actorId).toBe("b");
    expect(await uow.turnActions.latest(turnId, TurnActionKind.Cancel)).toBeNull();
    await uow.commit();
  });

  test("the port is append-only", async () => {
    const { uow } = await seeded(SessionTurnState.Pending);
    expect(Object.getOwnPropertyNames(Object.getPrototypeOf(uow.turnActions)).filter((name) => name !== "constructor").sort()).toEqual(["append", "latest"].sort());
    await uow.commit();
  });
});

describe("turn.cancelled", () => {
  test.each([
    { name: "a person's cancel", actor: { actorId: "p1", actorKind: "person" }, expected: { actor_id: "p1", actor_kind: "person" } },
    { name: "a system cancel", actor: null, expected: { actor_id: null, actor_kind: null } },
  ])("carries the actor of $name", async ({ actor, expected }) => {
    const { uow, sessionId, turnId } = await seeded(SessionTurnState.Pending);
    if (actor !== null) {
      await uow.turnActions.append(newSessionTurnAction({ sessionId, turnId, kind: TurnActionKind.Cancel, ...actor }));
    }
    await uow.turns.cancelPending(turnId, START, "stop");
    await uow.commit();
    expect((await eventsOf(EventType.TurnCancelled, turnId))[0]).toMatchObject(expected);
  });
});

describe("turn.cancel_requested", () => {
  test("is emitted by markCancel with the actor and the reason code", async () => {
    const { uow, sessionId, turnId } = await seeded(SessionTurnState.Running);
    await uow.turnActions.append(newSessionTurnAction({ sessionId, turnId, kind: TurnActionKind.Cancel, actorId: "p1", actorKind: "person" }));
    expect(await uow.turns.markCancel(turnId, START, "stop")).toBe(true);
    await uow.commit();
    expect(await eventsOf(EventType.TurnCancelRequested, turnId)).toEqual([
      expect.objectContaining({ session_id: sessionId, turn_id: turnId, actor_id: "p1", actor_kind: "person", reason_code: "stop" }),
    ]);
  });

  test("is not emitted when the turn already ended", async () => {
    const { uow, turnId } = await seeded(SessionTurnState.FinalAnswer);
    expect(await uow.turns.markCancel(turnId, START, "stop")).toBe(false);
    await uow.commit();
    expect(await eventsOf(EventType.TurnCancelRequested, turnId)).toEqual([]);
  });
});
