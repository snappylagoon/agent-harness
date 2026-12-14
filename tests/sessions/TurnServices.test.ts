import { afterEach, expect, test } from "bun:test";
import { deferred } from "@agent-harness/core";
import { SessionJournal } from "@agent-harness/sessions/Journal";
import { turnServices } from "@agent-harness/sessions/TurnServices";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import { seedSession, seedTurn } from "../db/support";
import { openTestStore, type TestStore } from "../event-bus/StoreSupport";

const stores: TestStore[] = [];
afterEach(async () => { for (const store of stores.splice(0)) await store.close(); });

async function fixture() {
  const store = await openTestStore();
  stores.push(store);
  const uow = await store.storage.unitOfWork();
  const { session, timeline } = await seedSession(uow);
  const turn = await seedTurn(uow, session, timeline, 1);
  await uow.commit();
  const owner = turnServices(createSessionEnv({ uow }), new SessionJournal(uow, session, turn), session.id, turn.id);
  return { uow, owner, scope: { sessionId: session.id, turnId: turn.id, signal: new AbortController().signal } };
}

test.each(["failure", "cancel"] as const)("a service %s rolls back its writes before an explicit retry", async (ending) => {
  const { uow, owner, scope } = await fixture();
  owner.activate();
  const stop = new AbortController();
  const before = (await uow.sessions.get(scope.sessionId))!.title;
  await uow.commit();
  await expect(owner.services.run({ ...scope, signal: stop.signal }, async env => {
    await env.uow.sessions.setTitle(scope.sessionId, "discard", null);
    if (ending === "failure") throw new Error("fixture failure");
    stop.abort(new Error("fixture cancel"));
  })).rejects.toThrow(`fixture ${ending}`);
  await owner.services.run(scope, async env => {
    expect((await env.uow.sessions.get(scope.sessionId))!.title).toBe(before);
    await env.uow.sessions.setTitle(scope.sessionId, "retry", null);
  });
  expect((await uow.sessions.get(scope.sessionId))!.title).toBe("retry");
  await uow.commit();
});

test.each(["preparing", "session", "turn", "closed"] as const)("a %s service callback cannot acquire generation work", async mismatch => {
  const { owner, scope } = await fixture();
  if (mismatch !== "preparing") owner.activate();
  if (mismatch === "closed") owner.close();
  const given = { ...scope, ...(mismatch === "session" ? { sessionId: "other" } : mismatch === "turn" ? { turnId: "other" } : {}) };
  let called = false;
  await expect(owner.services.run(given, async () => { called = true; })).rejects.toThrow();
  expect(called).toBe(false);
});

test("closing a generation rolls back an in-flight callback and refuses its queued stale callback", async () => {
  const { uow, owner, scope } = await fixture();
  owner.activate();
  const staged = deferred();
  const release = deferred();
  const before = (await uow.sessions.get(scope.sessionId))!.title;
  await uow.commit();
  const writing = owner.services.run(scope, async env => {
    await env.uow.sessions.setTitle(scope.sessionId, "stale", null);
    staged.resolve();
    await release.promise;
  }).then(() => false, () => true);
  await staged.promise;
  let called = false;
  const queued = owner.services.run(scope, async () => { called = true; }).then(() => false, () => true);
  owner.close();
  release.resolve();
  expect(await writing).toBe(true);
  expect(await queued).toBe(true);
  expect(called).toBe(false);
  expect((await uow.sessions.get(scope.sessionId))!.title).toBe(before);
  await uow.commit();
});

test("an extracted borrowed method is revoked before a later callback in the same generation", async () => {
  const { uow, owner, scope } = await fixture();
  owner.activate();
  let write: typeof uow.sessions.setTitle | undefined;
  await owner.services.run(scope, async env => {
    write = env.uow.sessions.setTitle;
    await write(scope.sessionId, "inside callback", null);
  });
  expect(() => write!(scope.sessionId, "outside callback", null)).toThrow();
  await owner.services.run(scope, async env => {
    expect(() => write!(scope.sessionId, "another callback", null)).toThrow();
    expect((await env.uow.sessions.get(scope.sessionId))!.title).toBe("inside callback");
  });
});
