import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, spyOn, test } from "bun:test";

import { openStorage } from "@agent-harness/storage/Storage";
import { MemoryEmbeddingSchema } from "@agent-harness/sessions/MemoryQuery";
import { OWNER_ONLY, canAdminTenant, createVisibility } from "@agent-harness/sessions/Access";
import { type AiCaller, AiCallerSchema } from "@agent-harness/core/Caller";
import { exportMemories, listMemoryTombstones } from "@agent-harness/sessions/services/SessionMemoryAdmin";
import { MemoryAudienceSchema, MemoryQuerySchema } from "@agent-harness/sessions/MemoryQuery";
import { SCAN_BOUND } from "@agent-harness/sessions/search/Rank";
import { editSessionMemory, searchSessionMemory } from "@agent-harness/sessions/services/SessionMemory";
import { type SessionEnv, createSessionEnv } from "@agent-harness/sessions/services/Support";
import { SessionRefused } from "@agent-harness/sessions/Errors";
import { newEmbeddingJob, newSessionType, newSessionTypeSettings } from "@agent-harness/sessions/records/index";
import { embedPending, requeueMemories } from "@agent-harness/sessions/services/SessionEmbedding";
import { leaseOf } from "../db/support";
import { EMBEDDING, boundaryOf, embedded, embedderEnv, factWorld, fakeModel } from "./MemorySupport";

// the embedder reports a model that is down on the console: said once, not in every test
beforeAll(() => {
  spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("a fact is tenant-scoped", () => {
  test.each([null, ""])("a fact whose tenant is %p is refused at write", async (tenant) => {
    const world = await factWorld();
    const refused = world.fact("likes tea", { tenant: tenant as unknown as string });
    await expect(refused).rejects.toBeInstanceOf(SessionRefused);
    await expect(refused).rejects.toThrow("belongs to a tenant");
  });
});

describe("the newest vectors are served from an index", () => {
  test("the scan's order is the recency index's: no sort, a bounded read", async () => {
    const dir = mkdtempSync(join(tmpdir(), "recency-"));
    const file = join(dir, "recency.db");
    const storage = await openStorage(`sqlite:${file.replaceAll("\\", "/")}`);
    await storage.createSchema();
    const database = new Database(file, { readonly: true });
    const plan = database
      .query(
        `explain query plan select owner_id from session_vectors
          where tenant = 't' and owner_kind = 'edge' and model = 'm' and dimensions = 3
          order by embedded_at desc, owner_id asc, part_index asc, chunk_index asc limit 5`,
      )
      .all() as { detail: string }[];
    database.close();
    const text = plan.map((row) => row.detail).join(" | ");
    expect(text).toContain("ix_session_vectors_recency");
    expect(text).not.toContain("TEMP B-TREE");
  });
});

describe("resolution reads a bounded part of a boundary", () => {
  test("neighbours compare the newest embedded facts only, and say when that cut", async () => {
    const world = await factWorld();
    const at = (minute: number): Date => new Date(Date.UTC(2026, 0, 1, 12, minute));
    await embedded(world, "oldest", [1, 0], at(1));
    await embedded(world, "middle", [0, 1], at(2));
    await embedded(world, "newest", [0.6, 0.8], at(3));
    const boundary = boundaryOf(world.session);
    const cut = await world.uow.memories.neighbours(boundary, [1, 0], "m", 5, "none", 2);
    expect(cut.truncated).toBe(true);
    expect(cut.near.map(([fact]) => fact.statement)).toEqual(["newest", "middle"]);
    const whole = await world.uow.memories.neighbours(boundary, [1, 0], "m", 5, "none", 3);
    expect(whole.truncated).toBe(false);
    expect(whole.near[0]?.[0].statement).toBe("oldest");
  });

  test("the same statement is found past the bound, by its hash", async () => {
    const world = await factWorld();
    const oldest = await embedded(world, "Likes   TEA", [1, 0], new Date(Date.UTC(2026, 0, 1, 12, 1)));
    await embedded(world, "other", [0, 1], new Date(Date.UTC(2026, 0, 1, 12, 2)));
    const same = await world.uow.memories.sameStatement(boundaryOf(world.session), "likes tea", "none");
    expect(same.map((fact) => fact.id)).toEqual([oldest.id]);
  });
});

describe("a stale copy never overwrites a concurrent change", () => {
  test("targeted writes touch only their column, and a version check loses to the winner", async () => {
    const world = await factWorld();
    const fact = await world.fact("likes tea");
    const stale = await world.uow.memories.get(fact.id);
    // another unit supersedes it after the read
    expect(await world.uow.memories.setSupersededBy(fact.id, "winner", null)).toBe(1);
    await world.uow.memories.setTags(stale!.id, ["kept"]);
    await world.uow.memories.setCluster(stale!.id, "cluster");
    expect(await world.uow.memories.setSupersededBy(fact.id, null, null)).toBe(0);
    const now = await world.uow.memories.get(fact.id);
    expect([now?.supersededBy, now?.tags, now?.clusterId]).toEqual(["winner", ["kept"], "cluster"]);
  });
});

describe("an edit and the cluster", () => {
  test.each([
    ["a new statement leaves the cluster and its vector", { statement: "allergic to nuts" } as const, null, 0],
    ["the same statement keeps both", { kind: "preference" } as const, "shared", 1],
  ])("%s", async (_name, change, clusterId, vectors) => {
    const world = await factWorld();
    const old = await embedded(world, "likes tea", [1, 0], world.clock.now());
    await world.uow.memories.setCluster(old.id, "shared");
    await world.uow.commit();
    const env = createSessionEnv({ uow: world.uow, clock: world.clock, agents: null, heartbeatSeconds: 0 });
    const { memory } = await editSessionMemory(env, { caller: AiCallerSchema.parse({ id: "ann" }), memoryId: old.id, ...change });
    await world.uow.commit();
    expect(memory.clusterId).toBe(clusterId);
    expect((await world.uow.vectors.ofOwner("memory_fact", memory.id)).length).toBe(vectors);
  });
});

describe("a billed call is recorded whatever becomes of the pass", () => {
  test("the usage of an embedding call survives a pass that fails after it", async () => {
    const world = await factWorld();
    await world.fact("likes tea");
    const model = fakeModel();
    model.usage = { inputTokens: 5, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, units: [] };
    const turnIds: string[] = [];
    // a store that fails when the pass writes its vectors, and remembers what usage was recorded
    const failing = new Proxy(world.uow, {
      get: (target, property) => {
        const part = (target as never)[property as never] as object;
        if (property === "vectors") {
          return new Proxy(part, { get: (inner, method) => (method === "write" ? async () => { throw new Error("the write failed"); } : (inner as never)[method as never]) });
        }
        if (property === "usage") {
          return new Proxy(part, { get: (inner, method) => (method === "record" ? async (usage: { turnId: string }, items: never) => { turnIds.push(usage.turnId); return await (inner as never as { record: (...rest: unknown[]) => Promise<boolean> }).record(usage, items); } : (inner as never)[method as never]) });
        }
        return part;
      },
    });
    await expect(embedPending(embedderEnv({ uow: failing, clock: world.clock }, model), EMBEDDING)).rejects.toThrow("the write failed");
    await world.uow.rollback();
    expect((await world.uow.usage.totalsOfTurns(turnIds)).messages).toBe(1);
  });
});

describe("a fact's vector is of the current model", () => {
  test("a requeue that ran during a pass of an older model does not leave that pass's vector", async () => {
    const world = await factWorld();
    const fact = await world.fact("likes tea");
    let release = (): void => undefined;
    const model = fakeModel(null, new Promise<void>((resolve) => (release = resolve)));
    const pass = embedPending(embedderEnv(world, model), MemoryEmbeddingSchema.parse({ model: "fake:old", maxAttempts: 3 }));
    while (model.calls === 0) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    // the host changed its model while the old one's call was in flight: nothing is embedded yet, so nothing is requeued
    await requeueMemories(embedderEnv(world, fakeModel()), EMBEDDING.model);
    release();
    await pass;
    expect((await world.uow.memories.get(fact.id))?.embeddingModel).toBe("fake:old");
    await embedPending(embedderEnv(world, fakeModel()), EMBEDDING);
    expect((await world.uow.vectors.ofOwner("memory_fact", fact.id)).map((one) => one.model)).toEqual([EMBEDDING.model]);
    expect((await world.uow.memories.get(fact.id))?.embeddingModel).toBe(EMBEDDING.model);
  });
});

describe("an embedder's claim on an owner", () => {
  test("keeps a second claim off the owner until it is released or its lease ends", async () => {
    const world = await factWorld();
    await world.fact("likes tea");
    const claim = async (by: string, at = leaseOf().at) => (await world.uow.memories.claimUnembedded(10, 3, "m", leaseOf(by, at))).length;
    const later = new Date(leaseOf().until.getTime() + 1);
    expect([await claim("a"), await claim("b")]).toEqual([1, 0]);
    expect(await claim("b", later)).toBe(1);
    await world.uow.embeddingJobs.releaseClaims("b");
    expect(await claim("c")).toBe(1);
  });
});

describe("attempts are charged for what was sent to the model", () => {
  test("a model that cannot be resolved charges no owner and claims none", async () => {
    const world = await factWorld();
    const fact = await world.fact("likes tea");
    const out = await embedPending(embedderEnv(world, fakeModel("capabilities")), EMBEDDING);
    expect([out.claimed, out.failed, await world.uow.embeddingJobs.get("memory_fact", fact.id)]).toEqual([0, 0, null]);
  });

  test("an outage charges the owners it reached, never the batch", async () => {
    const world = await factWorld();
    for (const name of ["a", "b", "c", "d"]) {
      await world.fact(name);
    }
    const model = fakeModel("calls");
    await embedPending(embedderEnv(world, model), EMBEDDING);
    await world.uow.commit();
    const charged = await world.uow.embeddingJobs.statusCounts(world.session.tenant);
    expect(charged.pending).toBe(2);
  });

  test("one rule gives up: a limit lowered later gives up the job it passed, in claim, status and requeue", async () => {
    const world = await factWorld();
    const job = newEmbeddingJob({ ownerKind: "edge", ownerId: "turn:first", tenant: world.session.tenant, model: "m" });
    await world.uow.embeddingJobs.enqueue(job);
    for (let tried = 0; tried < 3; tried += 1) {
      await world.uow.embeddingJobs.recordAttempt("edge", job.ownerId, job.tenant, "m", "no", 5);
    }
    expect((await world.uow.embeddingJobs.statusCounts(job.tenant, "edge", 3)).given_up).toBe(1);
    expect((await world.uow.embeddingJobs.statusCounts(job.tenant, "edge", 5)).pending).toBe(1);
    expect(await world.uow.embeddingJobs.claim("edge", 10, 3, leaseOf())).toEqual([]);
    expect((await world.uow.embeddingJobs.get("edge", job.ownerId))?.state).toBe("given_up");
    expect(await world.uow.embeddingJobs.requeue("m", { maxAttempts: 3 })).toBe(1);
  });
});

describe("the tenant's memory as a whole is administered by an administrator", () => {
  const admin = Object.assign(Object.create(OWNER_ONLY) as typeof OWNER_ONLY, { visibility: () => createVisibility({ everything: true, tenant: "acme" }) });

  test.each([
    ["listing tombstones", (env: SessionEnv, caller: AiCaller) => listMemoryTombstones(env, { tenant: "acme", caller })],
    ["exporting facts", (env: SessionEnv, caller: AiCaller) => exportMemories(env, { tenant: "acme", caller })],
  ])("%s is refused to a caller who sees only their own sessions", async (_name, call) => {
    const world = await factWorld();
    const env = createSessionEnv({ uow: world.uow, clock: world.clock, agents: null, heartbeatSeconds: 0 });
    await expect(call(env, AiCallerSchema.parse({ id: "ann" }))).rejects.toThrow("administer");
    await expect(call({ ...env, access: admin }, AiCallerSchema.parse({ id: "ann" }))).resolves.toBeDefined();
  });
});

describe("canAdminTenant", () => {
  const policy = (visibility: ReturnType<typeof createVisibility>) => Object.assign(Object.create(OWNER_ONLY) as typeof OWNER_ONLY, { visibility: () => visibility });
  const ann = AiCallerSchema.parse({ id: "ann" });

  test.each([
    ["every session of any tenant", createVisibility({ everything: true }), true],
    ["every session of this tenant", createVisibility({ everything: true, tenant: "acme" }), true],
    ["every session of another tenant", createVisibility({ everything: true, tenant: "other" }), false],
    ["only some sessions", createVisibility({ ownerIds: ["ann"] }), false],
  ])("%s", (_name, visibility, expected) => {
    expect(canAdminTenant(policy(visibility), ann, "acme")).toBe(expected);
  });
});

describe("the types' visibilities are read together", () => {
  test("the latest settings of every type come in one call, whatever the versions", async () => {
    const world = await factWorld();
    const types = world.uow.sessionTypes;
    await types.add(newSessionType({ code: "team", name: "Team" }));
    for (const [code, version, visibility] of [["chat", 1, "owner"], ["chat", 2, "tenant"], ["team", 1, "owner"]] as const) {
      await types.addSettings(newSessionTypeSettings({ sessionType: code, version, config: { operations: { memory: { options: { visibility } } } } as never }));
    }
    const latest = await types.latestSettingsOfAll();
    expect([...latest].map(([code, layer]) => `${code}@${layer.version}`).sort()).toEqual(["chat@2", "team@1"]);
  });
});

describe("a search that read the bound says so", () => {
  test("memory_search over more facts than the scan reads is truncated, naming the bound", async () => {
    const world = await factWorld();
    await world.uow.sessionTypes.addSettings(newSessionTypeSettings({ sessionType: "chat", version: 1, config: { operations: { memory: { options: { visibility: "tenant" } } } } as never }));
    const first = await world.fact("fact 0 about tea");
    for (let index = 1; index <= SCAN_BOUND; index += 1) {
      await world.uow.memories.add({ ...first, id: randomUUID(), statement: `fact ${index} about tea`, createdAt: new Date(first.createdAt!.getTime() + index) });
    }
    await world.uow.commit();
    const env = createSessionEnv({ uow: world.uow, clock: world.clock, agents: null, heartbeatSeconds: 0 });
    const found = await searchSessionMemory(env, {
      tenant: world.session.tenant,
      caller: AiCallerSchema.parse({ id: "ann" }),
      audience: MemoryAudienceSchema.parse({ ownerId: "ann" }),
      query: MemoryQuerySchema.parse({ match: { text: "tea" } }),
    });
    expect([found.truncated, found.bound]).toEqual([true, { reason: "scan_bound", limit: SCAN_BOUND }]);
  }, 60_000);
});
