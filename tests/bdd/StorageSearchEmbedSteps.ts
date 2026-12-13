import { expect } from "bun:test";

import { EmbeddingJobState, newSessionMemory, newSessionTurnSummary, newSessionVector, type VectorOwnerKind } from "@agent-harness/sessions/records/index";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";
import { inUnit, type Store, storeOf } from "./StorageSteps";
import { steps } from "./Steps";
import type { World } from "./World";

// The conformance steps of what the embedder adds to search storage: another model's vectors removed after a re-embed, owners
// counted by model, a done job's note, the summary text an embedder reads, and the facts that wait for a cluster (claimed, skip
// locked). They run on every database the outlines name.

type State = { summaryId: string | null; held: string[] };

const states = new WeakMap<World, State>();

function stateOf(world: World): State {
  let state = states.get(world);
  if (state === undefined) {
    state = { summaryId: null, held: [] };
    states.set(world, state);
  }
  return state;
}

steps.step("the {string} {string} keeps only the vectors of the model {string}", async (world: World, kind: string, owner: string, model: string) => {
  const removed = await inUnit(storeOf(world), async (uow) => await uow.vectors.deleteOfOwnerExcept(kind as VectorOwnerKind, owner, model));
  expect(removed).toBeGreaterThan(0);
});

steps.step("the {string} owners of the tenant by model are {string}", async (world: World, kind: string, expected: string) => {
  const store = storeOf(world);
  const counts = await inUnit(store, async (uow) => await uow.vectors.modelCounts(store.session!.tenant, kind as VectorOwnerKind));
  expect(
    Object.entries(counts)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([model, count]) => `${model}=${count}`)
      .join(", "),
  ).toBe(expected);
});

steps.step("the {string} owner {string} is marked done noting {string}", async (world: World, kind: string, owner: string, note: string) => {
  await inUnit(storeOf(world), async (uow) => await uow.embeddingJobs.markDone(kind as VectorOwnerKind, owner, note));
});

steps.step("the {string} job {string} is done and notes {string}", async (world: World, kind: string, owner: string, note: string) => {
  const job = await inUnit(storeOf(world), async (uow) => await uow.embeddingJobs.get(kind as VectorOwnerKind, owner));
  expect<string>(job!.state).toBe(EmbeddingJobState.Done);
  expect(job!.lastError).toBe(note);
});

steps.step("a summary of {string} is written and read back as an embedding owner", async (world: World, content: string) => {
  const store = storeOf(world);
  await inUnit(store, async (uow) => {
    const summary = newSessionTurnSummary({
      turnId: store.turn!.id,
      sessionId: store.session!.id,
      tenant: store.session!.tenant,
      timelineId: store.session!.activeTimelineId!,
      content,
      producedBy: "heuristic",
    });
    await uow.summaries.addTurnSummary(summary);
    stateOf(world).summaryId = summary.id;
  });
  const found = await inUnit(store, async (uow) => await uow.embeddingJobs.summarySources([stateOf(world).summaryId!, "no-such-summary"]));
  expect(found).toHaveLength(1);
  expect(found[0]).toEqual({ id: stateOf(world).summaryId!, tenant: store.session!.tenant, sessionId: store.session!.id, content });
});

steps.step("{int} facts with no cluster are committed, one of them with a vector", async (world: World, count: number) => {
  const store = storeOf(world);
  await inUnit(store, async (uow) => {
    for (let index = 0; index < count; index += 1) {
      const fact = newSessionMemory({
        sessionId: store.session!.id,
        timelineId: store.session!.activeTimelineId!,
        sourceTurnId: store.turn!.id,
        kind: "fact",
        statement: `statement ${index}`,
        tenant: store.session!.tenant,
        agentRef: store.session!.agentRef,
        sessionType: store.session!.sessionType,
        ownerId: store.session!.ownerId,
        createdAt: new Date(1_000_000 + index),
      });
      await uow.memories.add(fact);
      if (index === 0) {
        await uow.vectors.write(newSessionVector({ ownerKind: "memory_fact", ownerId: fact.id, tenant: fact.tenant, sessionId: fact.sessionId, model: "m", vector: [1, 0] }));
      }
    }
  });
});

steps.step("claiming the facts with no cluster, at most {int}, finds {int}, the oldest first, vector or not", async (world: World, limit: number, count: number) => {
  const store = storeOf(world);
  const found = await inUnit(store, async (uow) => await uow.memories.claimUnresolved(limit, store.session!.tenant));
  expect(found.map((fact) => fact.statement)).toEqual(Array.from({ length: count }, (_, index) => `statement ${index}`));
});

steps.step("claiming the facts with no cluster of another tenant finds 0", async (world: World) => {
  const found = await inUnit(storeOf(world), async (uow) => await uow.memories.claimUnresolved(10, "another-tenant"));
  expect(found).toHaveLength(0);
});

steps.step("both connections claim one fact with no cluster each and hold it until both have claimed", async (world: World) => {
  const store = storeOf(world);
  const state = stateOf(world);
  const units = [await store.first.unitOfWork(), await store.second!.unitOfWork()];
  try {
    for (const uow of units) {
      state.held.push(...(await uow.memories.claimUnresolved(1, store.session!.tenant)).map((fact) => fact.id));
      if (!store.first.capabilities.concurrentUnits) {
        // one connection per process: they take their turn
        await uow.commit();
      }
    }
  } finally {
    for (const uow of units) {
      await uow.commit();
    }
  }
});

steps.step("where the database can skip locked rows the two facts are different", (world: World) => {
  const store = storeOf(world);
  const held = stateOf(world).held;
  expect(held.length).toBeGreaterThan(0);
  if (store.first.capabilities.skipLocked) {
    expect(new Set(held).size).toBe(2);
  }
});

