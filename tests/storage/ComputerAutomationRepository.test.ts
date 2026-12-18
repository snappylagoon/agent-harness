import { afterAll, expect, test } from "bun:test";
import { EventType } from "../../packages/event-bus/src";
import type { ComputerAutomationRecord, ComputerTarget } from "@agent-harness/sessions";
import { seedSession } from "../db/support";
import { openTestStore, type TestStore } from "../event-bus/StoreSupport";

const store: TestStore = await openTestStore();
afterAll(async () => await store.close());

type Log = { read(after: number, limit: number): Promise<{ type: string; subject: string | null; data: Record<string, unknown> }[]> };
const window = { windowId: "w", processId: 7, processCreationTime: 100 };
const identity = (sessionId: string) => ({ tenant: "default", sessionId, targetId: "tg", controllerInstanceId: "c", controllerEpoch: 1, leaseEpoch: 1, grantId: "gr", expiresAt: 9 });
const ready = { phase: "ready", observation: { target: { targetEpoch: 1 }, snapshot: null } } as const;

/** Runs `steps` on a fresh session in one unit and returns the computer events it committed, in order. */
async function events(steps: (repository: import("@agent-harness/sessions").IComputerAutomationRepository, sessionId: string) => Promise<void>) {
  const uow = await store.storage.unitOfWork();
  const { session } = await seedSession(uow);
  await uow.commit();
  const unit = await store.storage.unitOfWork();
  await steps(unit.computerAutomation, session.id);
  await unit.commit();
  const fresh = await store.storage.unitOfWork();
  try { return (await (fresh as unknown as { eventLog: Log }).eventLog.read(0, 1000)).filter(event => event.type.startsWith("computer.") && event.data["session_id"] === session.id); }
  finally { await fresh.commit(); }
}
const common = (sessionId: string, id: string) => ({ id: `${id}_${sessionId}`, tenant: "default", sessionId, callerId: "ann", requestId: id, revision: 1, createdAt: 1, updatedAt: 1 });
const target = (sessionId: string, state: ComputerTarget["state"], revision = 1): ComputerTarget => ({ ...common(sessionId, "tg"), revision, kind: "target", identity: identity(sessionId), state });

test("a grant and its revoke publish grant_changed in the same transaction", async () => {
  const published = await events(async (repository, sessionId) => {
    const grant: ComputerAutomationRecord = { ...common(sessionId, "gr"), kind: "grant", mode: "drive", window, screenshots: false, expiresAt: 9, state: { phase: "approved" } };
    await repository.add(grant);
    expect(await repository.approvedGrants("default", 10)).toHaveLength(1);
    await repository.replace({ ...grant, revision: 2, state: { phase: "revoked" } }, 1);
    expect(await repository.approvedGrants("default", 10)).toHaveLength(0);
  });
  expect(published.map(event => [event.type, event.data["state"]])).toEqual([[EventType.ComputerGrantChanged, "approved"], [EventType.ComputerGrantChanged, "revoked"]]);
});

test("a target publishes takeover_detected when it starts waiting and person_resumed when it returns to ready, not when it closes", async () => {
  const waiting = { phase: "awaiting_person", reason: "user_takeover", prior: ready.observation } as const;
  const published = await events(async (repository, sessionId) => {
    await repository.add(target(sessionId, ready));
    await repository.replace(target(sessionId, waiting, 2), 1);
    await repository.replace(target(sessionId, ready, 3), 2);
    await repository.replace(target(sessionId, waiting, 4), 3);
    await repository.replace(target(sessionId, { phase: "closed", reason: "cancelled" }, 5), 4);
  });
  expect(published.map(event => [event.type, event.data["reason"]])).toEqual([[EventType.ComputerTakeoverDetected, "user_takeover"], [EventType.ComputerPersonResumed, "user_takeover"], [EventType.ComputerTakeoverDetected, "user_takeover"]]);
});

test("a stale revision does not replace and publishes nothing", async () => {
  const published = await events(async (repository, sessionId) => {
    await repository.add(target(sessionId, ready));
    expect(await repository.replace(target(sessionId, { phase: "closed", reason: "x" }, 3), 2)).toBe(false);
  });
  expect(published).toEqual([]);
});
