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

test.each(["unit", "repository", "environment", "descriptor"] as const)("a %s surface cannot retain a raw owner beyond its valid callback", async kind => {
  const { uow, owner, scope } = await fixture();
  owner.activate();
  let retained: unknown;
  await owner.services.run(scope, async env => {
    if (kind === "environment") retained = Object.getPrototypeOf(env)?.uow ?? Object.getOwnPropertyDescriptor(env, "uow")!.value;
    else if (kind === "descriptor") retained = Object.getOwnPropertyDescriptor(env.uow, "sessions")!.value;
    else {
      const surface = kind === "unit" ? env.uow : env.uow.sessions;
      // Exercise inherited dispatch when present; Object.valueOf on a facade may only return that facade.
      retained = typeof surface.valueOf === "function" ? surface.valueOf() : Object.prototype.valueOf.call(surface);
    }
    await env.uow.sessions.setTitle(scope.sessionId, "valid callback", null);
  });
  const staleWrite = await Promise.resolve().then(() => {
    const repository = kind === "unit" || kind === "environment" ? (retained as typeof uow).sessions : retained as typeof uow.sessions;
    return repository.setTitle(scope.sessionId, "escaped owner", null);
  }).then(() => true, () => false);
  const reopened = (uow as unknown as { pending: boolean }).pending;
  await uow.rollback();
  console.log(JSON.stringify({ kind, staleWrite, reopened }));
  expect(staleWrite).toBe(false);
  expect(reopened).toBe(false);
});

test.each(["repository", "unit", "transaction", "lostConnection"] as const)("a contract method cannot return its raw %s owner", async result => {
  const { uow, owner, scope } = await fixture();
  owner.activate();
  const get = uow.sessions.get;
  const lostConnection = uow.lostConnection;
  if (result === "lostConnection") uow.lostConnection = (() => uow) as unknown as typeof uow.lostConnection;
  else uow.sessions.get = (async function (this: typeof uow.sessions) {
    return result === "unit" ? uow : result === "transaction" ? Reflect.get(uow, "unit") : this;
  }) as unknown as typeof get;
  try {
    await expect(owner.services.run(scope, async env => result === "lostConnection"
      ? env.uow.lostConnection(new Error("fixture")) : await env.uow.sessions.get(scope.sessionId))).rejects.toThrow("raw transaction owner");
  } finally {
    uow.sessions.get = get;
    uow.lostConnection = lostConnection;
  }
});

test("borrowed surfaces expose contract descriptors without implementation or inherited owners", async () => {
  const { uow, owner, scope } = await fixture();
  owner.activate();
  let descriptorWrite: typeof uow.sessions.setTitle | undefined;
  let descriptorUnit: typeof uow | undefined;
  await owner.services.run(scope, async env => {
    expect(Object.getPrototypeOf(env) === null).toBe(true);
    descriptorUnit = Object.getOwnPropertyDescriptor(env, "uow")!.value;
    for (const surface of [env.uow, env.uow.sessions]) {
      expect(Object.getPrototypeOf(surface) === null).toBe(true);
      expect(Object.isFrozen(surface)).toBe(true);
      for (const key of ["constructor", "valueOf", "toString", "hasOwnProperty", "__defineGetter__", "__proto__", "unit", "manager", "seen", "announce"]) {
        expect(Reflect.get(surface, key)).toBeUndefined();
        expect(Object.getOwnPropertyDescriptor(surface, key)).toBeUndefined();
      }
    }
    descriptorWrite = Object.getOwnPropertyDescriptor(env.uow.sessions, "setTitle")!.value;
    await descriptorWrite!.call(null, scope.sessionId, "descriptor callback", null);
    const session = await env.uow.sessions.get(scope.sessionId);
    expect(session?.title).toBe("descriptor callback");
    expect(env.uow.lostConnection(new Error("ordinary fixture"))).toBe(false);
  });
  expect(() => descriptorWrite!(scope.sessionId, "stale descriptor", null)).toThrow();
  expect(() => descriptorUnit!.sessions.get(scope.sessionId)).toThrow();
});
