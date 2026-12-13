import { expect } from "bun:test";

import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import { type IStorage, openStorage } from "@agent-harness/storage/Storage";
import { SessionTurnState, newSession, newSessionJob, newSessionTimeline, newSessionTurn, newSessionType } from "@agent-harness/sessions/records/index";
import type { Session, SessionTurn } from "@agent-harness/sessions/records/index";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";
import { steps } from "./Steps";
import { World } from "./World";

// The conformance steps of storage: what every ORM adapter over every database must do the same (packages/storage/src/Storage.ts). A
// scenario names an `orm` (always mikro) and a `database`; the database is provisioned by `tests/bdd/storage/<database>.ts` (a
// fresh, empty store, and how to stop it) and `openStorage(url)` picks the driver from the URL.

type Provision = { readonly url: string; readonly stop?: () => Promise<void> };

export type Store = {
  readonly orm: string;
  readonly url: string;
  /** The connection that writes; and a second, on the same store, that reads and races it. */
  readonly first: IStorage;
  second: IStorage | null;
  session: Session | null;
  turn: SessionTurn | null;
  jobId: string | null;
  results: unknown[];
};

const stores = new WeakMap<World, Store>();

/** `work` in a unit of the first connection, committed; rolled back when it throws. */
export async function inUnit<T>(store: Store, work: (uow: ISessionUnitOfWork) => Promise<T>): Promise<T> {
  const uow = await store.first.unitOfWork();
  try {
    const result = await work(uow);
    await uow.commit();
    return result;
  } catch (error) {
    await uow.rollback();
    throw error;
  }
}

export function storeOf(world: World): Store {
  const store = stores.get(world);
  if (store === undefined) {
    throw new Error("no store: add 'Given a \"<database>\" store through the \"<orm>\" ORM'");
  }
  return store;
}

export async function secondOf(store: Store): Promise<IStorage> {
  store.second ??= await openStorage(store.url);
  return store.second;
}

// ── a store, provisioned and opened ────────────────────────────────────────────────────────────────────────────────────

steps.step("a {string} store through the {string} ORM", async (world: World, database: string, orm: string) => {
  const provisioned = (await import(`./storage/${database}`)) as { provision(): Promise<Provision> };
  const made = await provisioned.provision();
  const first = await openStorage(made.url);
  expect(first.orm).toBe(orm);
  expect(first.database).toBe(database);
  await first.createSchema();
  const store: Store = { orm, url: made.url, first, second: null, session: null, turn: null, jobId: null, results: [] };
  stores.set(world, store);
  world.asyncCleanups.push(async () => {
    await store.second?.close();
    await first.close();
    await made.stop?.();
  });
});

steps.step("a second connection to the same store", async (world: World) => {
  await secondOf(storeOf(world));
});

// ── what is written, and read back ───────────────────────────────────────────────────────────────────────────────────

const TITLE = "Zażółć gęślą jaźń 🚀 日本語 — “quotes” and a newline\nand a tab\t";
const SNAPSHOT = { nested: { list: [1, 2, 3], flag: true, nothing: null, text: "x".repeat(2000) }, number: 3.5 };

export async function seed(uow: ISessionUnitOfWork, store: Store, parent: Session | null = null): Promise<{ session: Session; turn: SessionTurn }> {
  if ((await uow.sessionTypes.get("chat")) === null) {
    await uow.sessionTypes.add(newSessionType({ code: "chat", name: "Chat" }));
  }
  const session = newSession({
    agentRef: "agent",
    sessionType: "chat",
    ownerId: "ann",
    title: TITLE,
    ...(parent === null ? {} : { parentSessionId: parent.id }),
  });
  await uow.sessions.add(session);
  const timeline = newSessionTimeline({ sessionId: session.id });
  await uow.timelines.add(timeline);
  session.activeTimelineId = timeline.id;
  await uow.sessions.save(session);
  const turn = newSessionTurn({ sessionId: session.id, originTimelineId: timeline.id, depth: 1, snapshot: SNAPSHOT, state: SessionTurnState.Pending });
  await uow.turns.add(turn);
  await uow.timelines.append({ timelineId: timeline.id, turnId: turn.id, depth: 1 });
  store.session ??= session;
  store.turn ??= turn;
  return { session, turn };
}

steps.step("the first connection writes a session with a turn and commits", async (world: World) => {
  const store = storeOf(world);
  const uow = await store.first.unitOfWork();
  await seed(uow, store);
  await uow.commit();
});

steps.step("the first connection writes a session with a turn and rolls back", async (world: World) => {
  const store = storeOf(world);
  const uow = await store.first.unitOfWork();
  await seed(uow, store);
  await uow.rollback();
});

steps.step("the second connection reads the session and the turn back with every field intact", async (world: World) => {
  const store = storeOf(world);
  const uow = await (await secondOf(store)).unitOfWork();
  const session = await uow.sessions.get(store.session!.id);
  const turn = await uow.turns.get(store.turn!.id);
  await uow.commit();
  expect(session).not.toBeNull();
  expect(turn).not.toBeNull();
  expect(session!.title).toBe(TITLE);
  expect(session!.ownerId).toBe("ann");
  expect(session!.createdAt?.getTime()).toBe(store.session!.createdAt?.getTime());
  expect(turn!.snapshot).toEqual(SNAPSHOT);
  expect(turn!.depth).toBe(1);
});

steps.step("the second connection sees the session", async (world: World) => {
  const store = storeOf(world);
  const uow = await (await secondOf(store)).unitOfWork();
  const found = await uow.sessions.get(store.session!.id);
  await uow.commit();
  expect(found).not.toBeNull();
});

steps.step("the second connection does not see the session", async (world: World) => {
  const store = storeOf(world);
  const uow = await (await secondOf(store)).unitOfWork();
  const found = await uow.sessions.get(store.session!.id);
  await uow.commit();
  expect(found).toBeNull();
});

// ── two connections at once ──────────────────────────────────────────────────────────────────────────────────────────

/** Both connections do `work` and commit: truly at once where the combination allows it, one after the other where it does not. */
export async function race<T>(store: Store, work: (uow: ISessionUnitOfWork, who: number) => Promise<T>): Promise<unknown[]> {
  const second = await secondOf(store);
  const units = [await store.first.unitOfWork(), await second.unitOfWork()];
  const run = async (uow: ISessionUnitOfWork, who: number): Promise<unknown> => {
    try {
      const result = await work(uow, who);
      await uow.commit();
      return result;
    } catch (error) {
      await uow.rollback();
      return error;
    }
  };
  if (store.first.capabilities.concurrentUnits) {
    return await Promise.all(units.map((uow, who) => run(uow, who)));
  }
  return [await run(units[0]!, 0), await run(units[1]!, 1)];
}

steps.step("a pending turn is committed", async (world: World) => {
  const store = storeOf(world);
  const uow = await store.first.unitOfWork();
  await seed(uow, store);
  await uow.commit();
});

steps.step("both connections try to claim the turn at the same time", async (world: World) => {
  const store = storeOf(world);
  store.results = await race(store, async (uow, who) => await uow.turns.claim(store.turn!.id, `worker-${who}`, new Date()));
});

steps.step("exactly one claim succeeded", (world: World) => {
  const results = storeOf(world).results;
  expect(results.filter((one) => one === true)).toHaveLength(1);
  expect(results.filter((one) => one === false || one instanceof Error).length).toBe(results.length - 1);
});

steps.step("a job that has ended is committed", async (world: World) => {
  const store = storeOf(world);
  const uow = await store.first.unitOfWork();
  const { session, turn } = await seed(uow, store);
  const job = newSessionJob({ sessionId: session.id, turnId: turn.id, callId: "call-1", tool: "run_tests", startedAt: new Date() });
  await uow.jobs.add(job);
  await uow.jobs.finish(job.id, { state: "succeeded", output: "212 passed", at: new Date() });
  await uow.commit();
  store.jobId = job.id;
});

steps.step("both connections try to claim the job's delivery at the same time", async (world: World) => {
  const store = storeOf(world);
  store.results = await race(store, async (uow) => await uow.jobs.claimDelivery(store.jobId!, new Date()));
});

steps.step("exactly one delivery was claimed", (world: World) => {
  const results = storeOf(world).results;
  expect(results.filter((one) => one === true)).toHaveLength(1);
});

// ── a tree of sessions ─────────────────────────────────────────────────────────────────────────────────────────────────

steps.step("a session with two child sessions is committed", async (world: World) => {
  const store = storeOf(world);
  const uow = await store.first.unitOfWork();
  const { session } = await seed(uow, store);
  await seed(uow, store, session);
  await seed(uow, store, session);
  await uow.commit();
});

steps.step("the second connection lists two children of the session", async (world: World) => {
  const store = storeOf(world);
  const uow = await (await secondOf(store)).unitOfWork();
  const children = await uow.sessions.childrenOf(store.session!.id);
  await uow.commit();
  expect(children).toHaveLength(2);
  expect(children.every((child) => child.parentSessionId === store.session!.id)).toBe(true);
});

steps.step("the first connection deletes the session and commits", async (world: World) => {
  const store = storeOf(world);
  const uow = await store.first.unitOfWork();
  await uow.sessions.delete(store.session!.id);
  await uow.commit();
});

steps.step("the turn of that session is gone", async (world: World) => {
  const store = storeOf(world);
  const uow = await store.first.unitOfWork();
  const turn = await uow.turns.get(store.turn!.id);
  await uow.commit();
  expect(turn).toBeNull();
});

// ── constraints the schema declares ────────────────────────────────────────────────────────────────────────────────────

steps.step("storing a rating of {int} on the turn is refused, and a rating of {int} is kept", async (world: World, bad: number, good: number) => {
  const store = storeOf(world);
  const now = new Date();
  const feedback = (rating: number) => ({ turnId: store.turn!.id, reviewedBy: "ann", rating, trust: "trusted", surface: "test", comment: null, createdAt: now, updatedAt: now });
  const refused = await store.first.unitOfWork();
  let error: unknown = null;
  try {
    await refused.feedback.add(feedback(bad) as never);
  } catch (caught) {
    error = caught;
  }
  await refused.rollback();
  expect(error).not.toBeNull();
  const kept = await store.first.unitOfWork();
  await kept.feedback.add(feedback(good) as never);
  await kept.commit();
  const reader = await (await secondOf(store)).unitOfWork();
  expect((await reader.feedback.turnFeedback(store.turn!.id, "ann"))?.rating).toBe(good as never);
  await reader.commit();
});

steps.step("feedback on a message that is not there is refused, and on one that is there it is kept and reads back as the record", async (world: World) => {
  const store = storeOf(world);
  const now = new Date();
  const feedback = (messageId: string) => ({
    turnId: store.turn!.id,
    messageId,
    reviewedBy: "ann",
    rating: 2,
    trust: "trusted",
    surface: "test",
    comment: null,
    createdAt: now,
    updatedAt: now,
  });
  const refused = await store.first.unitOfWork();
  let error: unknown = null;
  try {
    await refused.feedback.add(feedback("no-such-message") as never);
  } catch (caught) {
    error = caught;
  }
  await refused.rollback();
  expect(error).not.toBeNull();
  const kept = await store.first.unitOfWork();
  await kept.messages.append({ turnId: store.turn!.id, id: "m-1", sequence: 1, message: aiMessageFromText(AiRole.USER, "hello", { id: "m-1" }), createdAt: now } as never);
  await kept.feedback.add(feedback("m-1") as never);
  await kept.commit();
  const reader = await (await secondOf(store)).unitOfWork();
  const read = await reader.feedback.messageFeedback(store.turn!.id, "m-1", "ann");
  await reader.commit();
  expect(Object.keys(read ?? {}).sort()).toEqual(["comment", "createdAt", "messageId", "rating", "reviewedBy", "surface", "trust", "turnId", "updatedAt"]);
});

steps.step("a repair of a call that is not there is refused, and of one that is there it is kept and reads back", async (world: World) => {
  const store = storeOf(world);
  const call = (callId: string, repairOf: string | null) => ({
    turnId: store.turn!.id,
    callId,
    toolUseId: `tu-${callId}`,
    state: "pending",
    deadline: null,
    repairOf,
    parkedToken: null,
    call: {
      callId,
      toolUseId: `tu-${callId}`,
      step: 1,
      name: "save_note",
      input: {},
      state: "pending",
      attempt: 1,
      sourceMessageId: "m-1",
      sourceContentIndex: 0,
      caller: null,
      resultMessageId: null,
      decidedBy: null,
      deadline: null,
      dispatchedAt: null,
      resolvedAt: null,
      error: null,
      result: null,
    },
  });
  const refused = await store.first.unitOfWork();
  let error: unknown = null;
  try {
    await refused.toolCalls.add(call("c-2", "no-such-call") as never);
  } catch (caught) {
    error = caught;
  }
  await refused.rollback();
  expect(error).not.toBeNull();
  const kept = await store.first.unitOfWork();
  await kept.toolCalls.add(call("c-1", null) as never);
  await kept.toolCalls.add(call("c-2", "c-1") as never);
  await kept.commit();
  const reader = await (await secondOf(store)).unitOfWork();
  const read = await reader.toolCalls.get(store.turn!.id, "c-2");
  await reader.commit();
  expect(read?.repairOf).toBe("c-1");
  expect(Object.keys(read ?? {}).some((key) => key.startsWith("fk_"))).toBe(false);
});
