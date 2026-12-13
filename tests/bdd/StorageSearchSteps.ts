import { expect } from "bun:test";

import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { createVisibility } from "@agent-harness/sessions/Access";
import { branchFromMessage } from "@agent-harness/sessions/services/SessionBranching";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import {
  EmbeddingJobState,
  SessionTurnState,
  type SessionMemory,
  type SessionVector,
  TurnEdgeKind,
  type VectorOwnerKind,
  edgeOwnerId,
  newEmbeddingJob,
  newSessionMemory,
  newSessionTurnSummary,
  newSessionVector,
  turnEdgesOf,
} from "@agent-harness/sessions/records/index";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";
import { leaseOf } from "../db/support";
import { inUnit, type Store, seed, storeOf } from "./StorageSteps";
import { steps } from "./Steps";
import { moveTurnTo } from "./TurnMoves";
import type { World } from "./World";

// The conformance steps of search storage (docs/STORAGE.md): turn edges, vectors, the embedding queue, and the memory facts that
// keep their vector and tries there. They run on every database the outlines name.

type State = {
  factId: string | null;
  summaryId: string | null;
  requeued: number;
  /** The jobs each connection claimed and held in `both connections claim`. */
  held: string[];
  branched: string | null;
};

const states = new WeakMap<World, State>();

function stateOf(world: World): State {
  let state = states.get(world);
  if (state === undefined) {
    state = { factId: null, summaryId: null, requeued: 0, held: [], branched: null };
    states.set(world, state);
  }
  return state;
}

async function messageOf(uow: ISessionUnitOfWork, store: Store, id: string, sequence: number, role: AiRole): Promise<void> {
  await uow.messages.append({
    turnId: store.turn!.id,
    id,
    sequence,
    message: aiMessageFromText(role, `text of ${id}`, { id }),
    createdAt: new Date(),
  });
}

const turnOf = (store: Store) => ({ turnId: store.turn!.id, sessionId: store.session!.id, tenant: store.session!.tenant });

/** The first and the last message of a turn written with its edges. */
async function writeTurn(store: Store, ids: readonly string[]): Promise<void> {
  await inUnit(store, async (uow) => {
    for (const [index, id] of ids.entries()) {
      await messageOf(uow, store, id, index, index === 0 ? AiRole.USER : AiRole.ASSISTANT);
    }
    const last = ids[ids.length - 1]!;
    const role = (index: number): string => (index === 0 ? AiRole.USER.value : AiRole.ASSISTANT.value);
    for (const edge of turnEdgesOf(turnOf(store), { role: role(0), messageId: ids[0]! }, { role: role(ids.length - 1), messageId: last })) {
      await uow.edges.add(edge);
    }
  });
}

const flat = (items: readonly { readonly edge: string; readonly messageId: string }[]): string =>
  items.map((one) => `${one.edge}:${one.messageId}`).join(", ");

// ── edges ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

steps.step("the turn's only message {string} is written with its edges", async (world: World, id: string) => {
  await writeTurn(storeOf(world), [id]);
});

steps.step("the turn's messages {string} and {string} are written with their edges", async (world: World, first: string, last: string) => {
  await writeTurn(storeOf(world), [first, last]);
});

steps.step("the second connection reads one edge of the turn, {string} pointing at {string}, holding no text", async (world: World, edge: string, id: string) => {
  const store = storeOf(world);
  const uow = await store.second!.unitOfWork();
  const edges = await uow.edges.ofTurn(store.turn!.id);
  await uow.commit();
  expect(edges).toHaveLength(1);
  expect<string>(edges[0]!.edge).toBe(edge);
  expect(edges[0]!.messageId).toBe(id);
  expect(edges[0]!.role).toBe(AiRole.USER.value);
  expect(Object.keys(edges[0]!).sort()).toEqual(["edge", "messageId", "role", "sessionId", "tenant", "turnId"]);
});

async function edgesAs(world: World, who: { ownerIds: string[]; tenant: string | null }): Promise<string> {
  const store = storeOf(world);
  const uow = await store.first.unitOfWork();
  const edges = await uow.edges.ofSession(store.session!.id, createVisibility(who));
  await uow.commit();
  return flat(edges);
}

steps.step("the edges of the session read as its owner are {string}", async (world: World, expected: string) => {
  expect(await edgesAs(world, { ownerIds: [storeOf(world).session!.ownerId], tenant: storeOf(world).session!.tenant })).toBe(expected);
});

steps.step("the edges of the session read as another person are {string}", async (world: World, expected: string) => {
  expect(await edgesAs(world, { ownerIds: ["bob"], tenant: storeOf(world).session!.tenant })).toBe(expected);
});

steps.step("the edges of the session read as another tenant are {string}", async (world: World, expected: string) => {
  expect(await edgesAs(world, { ownerIds: [storeOf(world).session!.ownerId], tenant: "other-tenant" })).toBe(expected);
});

steps.step("an edge onto a message that is not there is refused", async (world: World) => {
  const store = storeOf(world);
  const refused = await store.first.unitOfWork();
  let error: unknown = null;
  try {
    for (const edge of turnEdgesOf(turnOf(store), { role: AiRole.USER.value, messageId: "no-such-message" }, { role: AiRole.USER.value, messageId: "no-such-message" })) {
      await refused.edges.add(edge);
    }
  } catch (caught) {
    error = caught;
  }
  await refused.rollback();
  expect(error).not.toBeNull();
});

// ── turn summaries ─────────────────────────────────────────────────────────────────────────────────────────────────────

steps.step("a summary of the turn is written", async (world: World) => {
  const store = storeOf(world);
  await inUnit(store, async (uow) => {
    const summary = newSessionTurnSummary({
      ...turnOf(store),
      timelineId: store.session!.activeTimelineId!,
      content: "the user asked, the agent answered",
      producedBy: "heuristic",
    });
    await uow.summaries.addTurnSummary(summary);
    stateOf(world).summaryId = summary.id;
  });
});

steps.step("the second connection reads the summary of the turn with its tenant and its session", async (world: World) => {
  const store = storeOf(world);
  const uow = await store.second!.unitOfWork();
  const found = await uow.summaries.turnSummary(store.turn!.id, store.session!.activeTimelineId!);
  await uow.commit();
  expect(found).not.toBeNull();
  expect(found!.id).toBe(stateOf(world).summaryId!);
  expect(found!.tenant).toBe(store.session!.tenant);
  expect(found!.sessionId).toBe(store.session!.id);
});

steps.step("the summaries of the session are {int}", async (world: World, count: number) => {
  const store = storeOf(world);
  const uow = await store.first.unitOfWork();
  const found = await uow.summaries.turnSummariesOf(store.session!.id);
  await uow.commit();
  expect(found).toHaveLength(count);
});

// ── vectors ────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A vector of `dimensions` numbers that depends on `seed`. */
const vectorOf = (dimensions: number, seed: number): number[] => Array.from({ length: dimensions }, (_, index) => (index + 1) * 0.5 + seed);

steps.step(
  "the {string} {string} is given {int} vectors of the model {string} and {int} dimensions",
  async (world: World, kind: string, owner: string, count: number, model: string, dimensions: number) => {
    const store = storeOf(world);
    await inUnit(store, async (uow) => {
      for (let chunk = 0; chunk < count; chunk += 1) {
        await uow.vectors.write(
          newSessionVector({
            ownerKind: kind as VectorOwnerKind,
            ownerId: owner,
            tenant: store.session!.tenant,
            sessionId: store.session!.id,
            model,
            chunkIndex: chunk,
            vector: vectorOf(dimensions, chunk),
          }),
        );
      }
    });
  },
);

steps.step("the {string} {string} has {int} vectors", async (world: World, kind: string, owner: string, count: number) => {
  const store = storeOf(world);
  const found = await inUnit(store, async (uow) => await uow.vectors.ofOwner(kind as VectorOwnerKind, owner));
  expect(found).toHaveLength(count);
  for (const one of found) {
    expect(one.dimensions).toBe(one.vector.length);
    expect(one.embeddedAt).not.toBeNull();
  }
});

async function scan(world: World, kind: string, model: string, dimensions: number, limit: number, ownerIds: string[] | null): Promise<SessionVector[]> {
  const store = storeOf(world);
  const visible = ownerIds === null ? null : createVisibility({ ownerIds, tenant: store.session!.tenant });
  return [
    ...(await inUnit(
      store,
      async (uow) => await uow.vectors.scan({ tenant: store.session!.tenant, ownerKind: kind as VectorOwnerKind, model, dimensions, limit, visible }),
    )),
  ];
}

steps.step(
  "a scan of {string} vectors of the model {string} at {int} dimensions, at most {int}, finds {int}",
  async (world: World, kind: string, model: string, dimensions: number, limit: number, count: number) => {
    const found = await scan(world, kind, model, dimensions, limit, null);
    expect(found).toHaveLength(count);
    expect(found.every((one) => one.model === model && one.vector.length === dimensions)).toBe(true);
  },
);

steps.step(
  "a scan as another person of {string} vectors of the model {string} at {int} dimensions finds {int}",
  async (world: World, kind: string, model: string, dimensions: number, count: number) => {
    expect(await scan(world, kind, model, dimensions, 10, ["bob"])).toHaveLength(count);
  },
);

steps.step(
  "a scan as the owner of {string} vectors of the model {string} at {int} dimensions finds {int}",
  async (world: World, kind: string, model: string, dimensions: number, count: number) => {
    expect(await scan(world, kind, model, dimensions, 10, [storeOf(world).session!.ownerId])).toHaveLength(count);
  },
);

steps.step("the vectors of the {string} {string} are deleted", async (world: World, kind: string, owner: string) => {
  const store = storeOf(world);
  const removed = await inUnit(store, async (uow) => await uow.vectors.deleteOfOwner(kind as VectorOwnerKind, owner));
  expect(removed).toBeGreaterThan(0);
});

// ── the queue ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const ids = (list: string): string[] => list.split(",").map((one) => one.trim()).filter((one) => one !== "");

steps.step("the {string} owners {string} are queued for the model {string}", async (world: World, kind: string, owners: string, model: string) => {
  const store = storeOf(world);
  await inUnit(store, async (uow) => {
    for (const [index, owner] of ids(owners).entries()) {
      await uow.embeddingJobs.enqueue(
        newEmbeddingJob({ ownerKind: kind as VectorOwnerKind, ownerId: owner, tenant: store.session!.tenant, model, enqueuedAt: new Date(1_000_000 + index) }),
      );
    }
  });
});

steps.step(
  "a claim of {int} {string} jobs with at most {int} attempts returns {string}",
  async (world: World, limit: number, kind: string, attempts: number, expected: string) => {
    const claimed = await inUnit(storeOf(world), async (uow) => {
      const jobs = await uow.embeddingJobs.claim(kind as VectorOwnerKind, limit, attempts, leaseOf());
      // what is asked is the queue's order, not the lease: let go, so the next claim sees the same queue
      await uow.embeddingJobs.releaseClaims(leaseOf().by);
      return jobs;
    });
    expect(claimed.map((job) => job.ownerId).join(", ")).toBe(expected);
  },
);

steps.step(
  "a failed try is recorded on the {string} owner {string} for the model {string} with at most {int} attempts",
  async (world: World, kind: string, owner: string, model: string, attempts: number) => {
    const store = storeOf(world);
    await inUnit(store, async (uow) => {
      await uow.embeddingJobs.recordAttempt(kind as VectorOwnerKind, owner, store.session!.tenant, model, "the model was down", attempts);
    });
  },
);

steps.step("the {string} job {string} has {int} attempts and the state {string}", async (world: World, kind: string, owner: string, attempts: number, state: string) => {
  const job = await inUnit(storeOf(world), async (uow) => await uow.embeddingJobs.get(kind as VectorOwnerKind, owner));
  expect(job).not.toBeNull();
  expect(job!.attempts).toBe(attempts);
  expect<string>(job!.state).toBe(state);
  if (attempts > 0 && state !== (EmbeddingJobState.Pending as string)) {
    expect(job!.lastError).toBe("the model was down");
  }
});

steps.step("the {string} owner {string} is marked done", async (world: World, kind: string, owner: string) => {
  await inUnit(storeOf(world), async (uow) => await uow.embeddingJobs.markDone(kind as VectorOwnerKind, owner));
});

steps.step("the jobs of the tenant are {int} pending, {int} done and {int} given up", async (world: World, pending: number, done: number, givenUp: number) => {
  const store = storeOf(world);
  const counts = await inUnit(store, async (uow) => await uow.embeddingJobs.statusCounts(store.session!.tenant));
  expect(counts).toEqual({ pending, done, given_up: givenUp });
});

steps.step("the jobs are queued again for the model {string}", async (world: World, model: string) => {
  stateOf(world).requeued = await inUnit(storeOf(world), async (uow) => await uow.embeddingJobs.requeue(model));
});

steps.step("{int} jobs were queued again", (world: World, count: number) => {
  expect(stateOf(world).requeued).toBe(count);
});

steps.step("both connections claim one {string} job each and hold it until both have claimed", async (world: World, kind: string) => {
  const store = storeOf(world);
  const state = stateOf(world);
  const units = [await store.first.unitOfWork(), await store.second!.unitOfWork()];
  try {
    if (store.first.capabilities.concurrentUnits) {
      for (const uow of units) {
        state.held.push(...(await uow.embeddingJobs.claim(kind as VectorOwnerKind, 1, 3, leaseOf())).map((job) => job.ownerId));
      }
    } else {
      // one connection per process: they take their turn
      for (const uow of units) {
        state.held.push(...(await uow.embeddingJobs.claim(kind as VectorOwnerKind, 1, 3, leaseOf())).map((job) => job.ownerId));
        await uow.commit();
      }
    }
  } finally {
    for (const uow of units) {
      await uow.commit();
    }
    await inUnit(store, async (uow) => await uow.embeddingJobs.releaseClaims(leaseOf().by));
  }
});

steps.step("where the database can skip locked rows the two jobs are different", (world: World) => {
  const store = storeOf(world);
  const held = stateOf(world).held;
  expect(held.length).toBeGreaterThan(0);
  if (store.first.capabilities.skipLocked) {
    expect(held).toHaveLength(2);
    expect(new Set(held).size).toBe(2);
  }
});

// ── memory facts over the vector table ───────────────────────────────────────────────────────────────────────────────────

function factOf(store: Store): SessionMemory {
  return newSessionMemory({
    sessionId: store.session!.id,
    timelineId: store.session!.activeTimelineId!,
    sourceTurnId: store.turn!.id,
    kind: "fact",
    statement: "the deploys go through the blue pipeline",
    tenant: store.session!.tenant,
    agentRef: store.session!.agentRef,
    sessionType: store.session!.sessionType,
    ownerId: store.session!.ownerId,
  });
}

steps.step("a fact is committed", async (world: World) => {
  const store = storeOf(world);
  await inUnit(store, async (uow) => {
    const fact = factOf(store);
    await uow.memories.add(fact);
    stateOf(world).factId = fact.id;
  });
});

steps.step("claiming facts with at most {int} attempts finds {int}", async (world: World, attempts: number, count: number) => {
  const claimed = await inUnit(storeOf(world), async (uow) => {
    const facts = await uow.memories.claimUnembedded(10, attempts, "m", leaseOf());
    await uow.embeddingJobs.releaseClaims(leaseOf().by);
    return facts;
  });
  expect(claimed).toHaveLength(count);
});

steps.step("the fact is given a vector of the model {string}", async (world: World, model: string) => {
  const store = storeOf(world);
  await inUnit(store, async (uow) => {
    await uow.vectors.write(
      newSessionVector({
        ownerKind: "memory_fact",
        ownerId: stateOf(world).factId!,
        tenant: store.session!.tenant,
        sessionId: store.session!.id,
        model,
        vector: vectorOf(8, 1),
      }),
    );
  });
});

steps.step("the fact is put in a cluster", async (world: World) => {
  await inUnit(storeOf(world), async (uow) => {
    const fact = await uow.memories.get(stateOf(world).factId!);
    fact!.clusterId = "cluster-1";
    await uow.memories.save(fact!);
  });
});

steps.step("{int} failed tries are recorded on the fact with at most {int} attempts", async (world: World, tries: number, attempts: number) => {
  const store = storeOf(world);
  await inUnit(store, async (uow) => {
    for (let index = 0; index < tries; index += 1) {
      await uow.embeddingJobs.recordAttempt("memory_fact", stateOf(world).factId!, store.session!.tenant, "model-a", "no vector", attempts);
    }
  });
});

steps.step("the embedding status of the tenant is {int} pending, {int} given up and no vector", async (world: World, pending: number, givenUp: number) => {
  const store = storeOf(world);
  const status = await inUnit(store, async (uow) => await uow.memories.embeddingStatus(store.session!.tenant));
  expect(status).toEqual([pending, givenUp, {}]);
});

steps.step("the embedding status of the tenant is {int} pending, {int} given up and {string} {int}", async (world: World, pending: number, givenUp: number, model: string, count: number) => {
  const store = storeOf(world);
  const status = await inUnit(store, async (uow) => await uow.memories.embeddingStatus(store.session!.tenant));
  expect(status).toEqual([pending, givenUp, { [model]: count }]);
});

steps.step("the facts are queued again for the model {string}", async (world: World, model: string) => {
  stateOf(world).requeued = await inUnit(storeOf(world), async (uow) => await uow.memories.requeue(model));
});

steps.step("{int} facts were queued again", (world: World, count: number) => {
  expect(stateOf(world).requeued).toBe(count);
});

// ── cascades ───────────────────────────────────────────────────────────────────────────────────────────────────────────

const EDGE_KINDS = [TurnEdgeKind.First, TurnEdgeKind.Last] as const;

steps.step("a turn with two messages, a summary and a fact, each embedded and queued, is committed", async (world: World) => {
  const store = storeOf(world);
  const state = stateOf(world);
  await inUnit(store, async (uow) => await seed(uow, store));
  await writeTurn(store, ["m-1", "m-2"]);
  await inUnit(store, async (uow) => {
    const summary = newSessionTurnSummary({ ...turnOf(store), timelineId: store.session!.activeTimelineId!, content: "a summary", producedBy: "heuristic" });
    await uow.summaries.addTurnSummary(summary);
    const fact = factOf(store);
    await uow.memories.add(fact);
    state.summaryId = summary.id;
    state.factId = fact.id;
    const owners: [VectorOwnerKind, string][] = [
      ...EDGE_KINDS.map((edge): [VectorOwnerKind, string] => ["edge", edgeOwnerId(store.turn!.id, edge)]),
      ["turn_summary", summary.id],
      ["memory_fact", fact.id],
    ];
    for (const [kind, owner] of owners) {
      await uow.vectors.write(newSessionVector({ ownerKind: kind, ownerId: owner, tenant: store.session!.tenant, sessionId: store.session!.id, model: "model-a", vector: vectorOf(4, 1) }));
      await uow.embeddingJobs.enqueue(newEmbeddingJob({ ownerKind: kind, ownerId: owner, tenant: store.session!.tenant, model: "model-a" }));
    }
  });
});

type Left = { edges: number; summaries: number; facts: number; vectors: Record<string, number>; jobs: Record<string, number> };

async function leftOf(world: World): Promise<Left> {
  const store = storeOf(world);
  const state = stateOf(world);
  return await inUnit(store, async (uow) => {
    const edges = await uow.edges.ofTurn(store.turn!.id);
    const summaries = await uow.summaries.turnSummariesOf(store.session!.id);
    const fact = await uow.memories.get(state.factId!);
    const owners: [string, VectorOwnerKind, string][] = [
      ...EDGE_KINDS.map((edge): [string, VectorOwnerKind, string] => [`edge ${edge}`, "edge", edgeOwnerId(store.turn!.id, edge)]),
      ["summary", "turn_summary", state.summaryId!],
      ["fact", "memory_fact", state.factId!],
    ];
    const vectors: Record<string, number> = {};
    const jobs: Record<string, number> = {};
    for (const [name, kind, owner] of owners) {
      vectors[name] = (await uow.vectors.ofOwner(kind, owner)).length;
      jobs[name] = (await uow.embeddingJobs.get(kind, owner)) === null ? 0 : 1;
    }
    return { edges: edges.length, summaries: summaries.length, facts: fact === null ? 0 : 1, vectors, jobs };
  });
}

const NONE = { "edge first": 0, "edge last": 0, summary: 0, fact: 0 };
const ALL = { "edge first": 1, "edge last": 1, summary: 1, fact: 1 };

steps.step("nothing of the turn's edges, summary or fact, nor their vectors and jobs, is left", async (world: World) => {
  const left = await leftOf(world);
  expect(left).toEqual({ edges: 0, summaries: 0, facts: 0, vectors: NONE, jobs: NONE });
});

steps.step("the first connection removes the fact and commits", async (world: World) => {
  await inUnit(storeOf(world), async (uow) => await uow.memories.remove(stateOf(world).factId!));
});

steps.step("the fact's vector and job are gone and the edges' and the summary's stay", async (world: World) => {
  const left = await leftOf(world);
  expect(left).toEqual({ edges: 2, summaries: 1, facts: 0, vectors: { ...ALL, fact: 0 }, jobs: { ...ALL, fact: 0 } });
});

steps.step("the first connection removes the turn's edges and summaries and commits", async (world: World) => {
  const store = storeOf(world);
  await inUnit(store, async (uow) => {
    expect(await uow.edges.removeOfTurn(store.turn!.id)).toBe(2);
    expect(await uow.summaries.removeTurnSummaries(store.turn!.id)).toBe(1);
  });
});

steps.step("the edges' and the summary's vectors and jobs are gone and the fact's stay", async (world: World) => {
  const left = await leftOf(world);
  expect(left).toEqual({
    edges: 0,
    summaries: 0,
    facts: 1,
    vectors: { "edge first": 0, "edge last": 0, summary: 0, fact: 1 },
    jobs: { "edge first": 0, "edge last": 0, summary: 0, fact: 1 },
  });
});

// ── branching from a message ──

steps.step("the turn ends and its answer {string} is branched into a new session", async (world: World, answer: string) => {
  const store = storeOf(world);
  await inUnit(store, async (uow) => {
    await moveTurnTo(uow, store.turn!.id, SessionTurnState.FinalAnswer);
    const made = await branchFromMessage(createSessionEnv({ uow }), { caller: AiCallerSchema.parse({ id: "ann" }), sessionId: store.session!.id, messageId: answer });
    stateOf(world).branched = made.session.id;
  });
});

steps.step("the new session reads back with its own turn, both messages and both edges", async (world: World) => {
  const store = storeOf(world);
  const uow = await (store.second ?? store.first).unitOfWork();
  const id = stateOf(world).branched!;
  const [root] = await uow.timelines.ofSession(id);
  const [turn] = await uow.turns.onTimeline(root!.id);
  const messages = await uow.messages.ofTurns([turn!.id]);
  const edges = await uow.edges.ofTurn(turn!.id);
  await uow.commit();
  expect(turn!.originTurnId).toBe(store.turn!.id);
  expect(messages.map((one) => one.id)).toEqual(["m-1", "m-2"]);
  expect(flat(edges)).toBe("first:m-1, last:m-2");
});
