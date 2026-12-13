import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { ManualClock } from "@agent-harness/core/Clock";
import { newSessionType, newSessionTypeSettings, newSessionVector } from "@agent-harness/sessions/records/index";
import type { SessionMemory } from "@agent-harness/sessions/records/index";
import { embedPending, requeueMemories } from "@agent-harness/sessions/services/SessionEmbedding";
import { removeSessionMemory } from "@agent-harness/sessions/services/SessionMemory";
import { ensureSubAgentSessionType } from "@agent-harness/sessions/services/SessionSubAgents";
import { resolveMemory } from "@agent-harness/sessions/services/SessionMemoryResolution";
import { type IStorage, openStorage } from "@agent-harness/storage/Storage";
import { provision } from "../bdd/storage/postgres";
import { START } from "../db/support";
import { EMBEDDING, embedderEnv, factWorld, fakeModel } from "./MemorySupport";

// What only a PostgreSQL server shows (every lock is a no-op on SQLite): the embedder holds nothing across a model call, and no
// pair of units that touch one boundary waits on the other in a cycle. Two or three units each, on an embedded server.

const ann = AiCallerSchema.parse({ id: "ann" });
let storage: IStorage;
let stop: (() => Promise<void>) | undefined;

beforeAll(async () => {
  spyOn(console, "warn").mockImplementation(() => undefined);
  const made = await provision();
  stop = made.stop;
  storage = await openStorage(made.url, { poolSize: 12 });
  await storage.createSchema();
}, 120_000);

afterAll(async () => {
  // the units the scenarios opened are not released one by one: dropping the database ends their connections
  await stop?.();
}, 60_000);

/** A store of its own for one scenario: a session type that shares its facts across the tenant, and a unit of work to use. */
async function world() {
  const clock = new ManualClock(START);
  const uow = await storage.unitOfWork();
  const code = `chat_${Math.random().toString(36).slice(2, 8)}`;
  await uow.sessionTypes.add(newSessionType({ code, name: "Chat" }));
  await uow.sessionTypes.addSettings(
    newSessionTypeSettings({ sessionType: code, version: 1, config: { operations: { memory: { options: { visibility: "tenant" } } } } as never, runtime: { graph: "chat", harness: null } }),
  );
  await uow.commit();
  const made = await factWorld({ clock, uow }, { sessionType: code, tenant: `acme_${code}` });
  return { ...made, other: async () => await storage.unitOfWork() };
}

/** A bounded wait: a unit blocked by another must fail the scenario, not hang it. */
async function within<T>(ms: number, what: string, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}: still waiting after ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** A promise and the function that settles it. */
function gate(): { readonly open: () => void; readonly closed: Promise<void> } {
  let open = (): void => undefined;
  const closed = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, closed };
}

async function until(check: () => boolean): Promise<void> {
  for (let tries = 0; tries < 200 && !check(); tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

describe("the embedder holds nothing across a model call", () => {
  test("a session's lock is taken while its facts are being embedded", async () => {
    const w = await world();
    await w.fact("likes tea");
    const held = gate();
    const model = fakeModel(null, held.closed);
    const pass = embedPending(embedderEnv(w, model), EMBEDDING);
    await until(() => model.calls > 0);
    const op = await w.other();
    // what startTurn, the queue and every memory op ask first: the session's row for update
    await within(3000, "the session's lock", op.sessions.get(w.session.id, { lock: true }));
    await op.commit();
    held.open();
    expect((await pass).embedded).toBe(1);
  }, 60_000);

  test("a fact removed while its vector is being made gets none", async () => {
    const w = await world();
    const fact = await w.fact("likes tea");
    const held = gate();
    const model = fakeModel(null, held.closed);
    const pass = embedPending(embedderEnv(w, model), EMBEDDING);
    await until(() => model.calls > 0);
    const op = await w.other();
    await within(3000, "the removal", op.memories.remove(fact.id));
    await op.commit();
    held.open();
    await pass;
    expect(await storage.unitOfWork().then(async (uow) => await uow.vectors.ofOwner("memory_fact", fact.id))).toEqual([]);
  }, 60_000);
});

describe("two embedders never embed one owner", () => {
  test("a second embedder skips the fact the first holds, and the model is called once", async () => {
    const w = await world();
    await w.fact("likes tea");
    const held = gate();
    const model = fakeModel(null, held.closed);
    const first = embedPending(embedderEnv(w, model), EMBEDDING);
    await until(() => model.calls > 0);
    const second = await within(5000, "the second embedder", embedPending(embedderEnv({ uow: await w.other(), clock: w.clock }, model), EMBEDDING));
    held.open();
    expect([(await first).embedded, second.claimed, model.calls]).toEqual([1, 0, 1]);
  }, 60_000);
});

describe("units on one boundary never wait on each other in a cycle", () => {
  /** A cluster of two facts, in two sessions of one owner, and two embedded facts the embedder has not resolved. */
  async function boundary() {
    const w = await world();
    const second = await factWorld({ clock: w.clock, uow: w.uow }, { sessionType: w.session.sessionType, tenant: w.session.tenant });
    const one = await w.fact("likes tea", { clusterId: "shared" });
    const two = await second.fact("likes tea", { clusterId: "shared" });
    const unresolved: SessionMemory[] = [await w.fact("likes tea"), await second.fact("likes tea")];
    for (const fact of [one, two, ...unresolved]) {
      await w.uow.vectors.write(newSessionVector({ ownerKind: "memory_fact", ownerId: fact.id, tenant: fact.tenant, sessionId: fact.sessionId, model: EMBEDDING.model, vector: [1, 0] }));
    }
    await w.uow.commit();
    return { w, one };
  }

  test("a resolver, a removal everywhere and a requeue run together", async () => {
    for (let round = 0; round < 3; round += 1) {
      const { w, one } = await boundary();
      const [resolver, remover, requeuer] = await Promise.all([w.other(), w.other(), w.other()]);
      const model = fakeModel();
      const results = await Promise.allSettled([
        (async () => {
          const out = await embedPending(embedderEnv({ uow: resolver, clock: w.clock }, model), EMBEDDING);
          await resolver.commit();
          return out;
        })(),
        (async () => {
          const env = embedderEnv({ uow: remover, clock: w.clock }, model);
          try {
            return await removeSessionMemory(env, { caller: ann, sessionId: w.session.id, memoryId: one.id, everywhere: true });
          } finally {
            await remover.commit();
          }
        })(),
        (async () => {
          const out = await requeueMemories(embedderEnv({ uow: requeuer, clock: w.clock }, model), EMBEDDING.model);
          await requeuer.commit();
          return out;
        })(),
      ]);
      const deadlocks = results.filter((one) => one.status === "rejected" && /deadlock|40P01/i.test(String(one.reason)));
      expect(deadlocks).toEqual([]);
    }
  }, 120_000);

  test("a resolution does not wait for a fact another unit holds, and never overwrites it", async () => {
    const { w } = await boundary();
    const [current] = await w.uow.memories.clusterMembers(["shared"]);
    const editor = await w.other();
    // the editor holds the cluster's current fact for update (an edit in progress)
    await editor.memories.get(current!.id, { lock: true });
    const [unresolved] = await w.uow.memories.claimUnresolved(1);
    const vector = (await w.uow.vectors.ofOwner("memory_fact", unresolved!.id))[0] ?? null;
    await w.uow.commit();
    const env = embedderEnv(w, fakeModel());
    await within(5000, "the resolution", resolveMemory(env, unresolved!, { vector }));
    // the editor finishes: its tags are what stand
    await editor.memories.setTags(current!.id, ["edited"]);
    await editor.commit();
    expect((await w.uow.memories.get(current!.id))?.tags).toEqual(["edited"]);
  }, 60_000);
});

describe("parallel delegates make the sub-agent session type once", () => {
  test("four units ensure it at once and all succeed", async () => {
    const units = await Promise.all([1, 2, 3, 4].map(async () => await storage.unitOfWork()));
    const results = await Promise.allSettled(
      units.map(async (uow) => {
        await ensureSubAgentSessionType(uow);
        await uow.commit();
      }),
    );
    expect(results.filter((one) => one.status === "rejected")).toEqual([]);
    expect((await units[0]!.sessionTypes.get("subagent"))?.name).toBe("Sub-agent");
  }, 60_000);
});
