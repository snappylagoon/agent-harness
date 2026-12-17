import { afterAll, describe, expect, test } from "bun:test";

import { AiErrorCode, PluginDataVectorMetric, PluginDataVectorState } from "@agent-harness/core";
import { ManualClock } from "@agent-harness/core/Clock";
import { newPluginVector, newPluginVectorState } from "@agent-harness/sessions/records/index";
import type { PluginDataKey } from "@agent-harness/sessions/repositories/index";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";
import { pgvectorServer, pgvectorUnit } from "../db/Pgvector";
import { fresh } from "../db/support";

// The plugin vector repository (docs/STORAGE.md) on the store the tests run on (brute force), and on pgvector when a server is reachable.

const KEY: PluginDataKey = { tenant: "t1", plugin: "notes", collection: "note", scopeKind: "user", scopeId: "u1" };
const COLLECTION = { tenant: KEY.tenant, plugin: KEY.plugin, collection: KEY.collection };
const MODEL = "m";
const at = (minute: number): Date => new Date(Date.UTC(2026, 0, 1, 12, minute));

/** Records a, b, c with vectors [1,0], [0.6,0.8], [0,1] in generation 1; the newest is c. */
async function world(uow: ISessionUnitOfWork, key: PluginDataKey = KEY) {
  const made: readonly [string, number[], number][] = [["a", [1, 0], 1], ["b", [0.6, 0.8], 2], ["c", [0, 1], 3]];
  for (const [id, vector, minute] of made) {
    await uow.pluginData.create(key, id, { id });
    await uow.pluginVectors.put(newPluginVector({ ...key, recordId: id, model: MODEL, generation: 1, vector, embeddedAt: at(minute) }));
  }
  await uow.commit();
}

const ask = (extra: object = {}) => ({ ...COLLECTION, generation: 1, vector: [1, 0], metric: PluginDataVectorMetric.Cosine, k: 10, scanLimit: 100, ...extra });

function rules(name: string, open: () => Promise<ISessionUnitOfWork>, scanBounded: boolean): void {
  describe(`${name}: the plugin vectors`, () => {
    test("each metric ranks by its own order", async () => {
      const uow = await open();
      await world(uow);
      const cases: readonly [PluginDataVectorMetric, string[]][] = [
        [PluginDataVectorMetric.Cosine, ["a", "b", "c"]],
        [PluginDataVectorMetric.Dot, ["a", "b", "c"]],
        [PluginDataVectorMetric.L2, ["a", "b", "c"]],
      ];
      for (const [metric, ids] of cases) {
        expect((await uow.pluginVectors.nearest(ask({ metric }))).hits.map((hit) => hit.recordId)).toEqual(ids);
      }
      expect((await uow.pluginVectors.nearest(ask({ vector: [0, 1] }))).hits.map((hit) => hit.recordId)).toEqual(["c", "b", "a"]);
    });

    test("k bounds the hits and a scope filter keeps the other scopes out", async () => {
      const uow = await open();
      await world(uow);
      await world(uow, { ...KEY, scopeId: "u2" });
      expect((await uow.pluginVectors.nearest(ask({ k: 2, scopes: [KEY] }))).hits.map((hit) => [hit.scopeId, hit.recordId])).toEqual([["u1", "a"], ["u1", "b"]]);
      expect(new Set((await uow.pluginVectors.nearest(ask())).hits.map((hit) => hit.scopeId))).toEqual(new Set(["u1", "u2"]));
    });

    test("a generation is isolated, and deleting one leaves the other", async () => {
      const uow = await open();
      await world(uow);
      await uow.pluginVectors.put(newPluginVector({ ...KEY, recordId: "a", model: "n", generation: 2, vector: [0, 1] }));
      expect((await uow.pluginVectors.nearest(ask({ generation: 2 }))).hits.map((hit) => hit.recordId)).toEqual(["a"]);
      expect(await uow.pluginVectors.deleteGeneration(COLLECTION, 2)).toBe(1);
      expect(await uow.pluginVectors.countGeneration(COLLECTION, 2)).toBe(0);
      expect(await uow.pluginVectors.countGeneration(COLLECTION, 1)).toBe(3);
    });

    test("deleting a record's vectors, or soft-deleting the record, removes it from the ranking", async () => {
      const uow = await open();
      await world(uow);
      expect(await uow.pluginVectors.deleteRecord(KEY, "a")).toBe(1);
      await uow.pluginData.delete(KEY, "b");
      expect((await uow.pluginVectors.nearest(ask())).hits.map((hit) => hit.recordId)).toEqual(["c"]);
    });

    test("a vector of another size is no candidate, and a length that is not the dimensions is refused", async () => {
      const uow = await open();
      await world(uow);
      expect((await uow.pluginVectors.nearest(ask({ vector: [1, 0, 0] }))).hits).toEqual([]);
      const wrong = { ...newPluginVector({ ...KEY, recordId: "a", model: MODEL, generation: 1, vector: [1, 0] }), dimensions: 3 };
      await expect(uow.pluginVectors.put(wrong)).rejects.toMatchObject({ code: AiErrorCode.VectorDimensionMismatch });
    });

    test(scanBounded ? "the scan is bounded to the newest rows and says it cut" : "the whole generation is ranked and nothing is reported cut", async () => {
      const uow = await open();
      await world(uow);
      const found = await uow.pluginVectors.nearest(ask({ scanLimit: 1 }));
      expect(found.truncated).toBe(scanBounded);
      expect(found.hits.map((hit) => hit.recordId)).toEqual(scanBounded ? ["c"] : ["a"]);
      expect((await uow.pluginVectors.nearest(ask({ scanLimit: 3 }))).truncated).toBe(false);
      expect((await uow.pluginVectors.capabilities()).scanBounded).toBe(scanBounded);
    });

    test("the lifecycle row is stored and replaced by its key", async () => {
      const uow = await open();
      expect(await uow.pluginVectors.getState(COLLECTION)).toBeNull();
      await uow.pluginVectors.putState(newPluginVectorState({ ...COLLECTION, model: MODEL, dimension: 2 }));
      await uow.pluginVectors.putState(
        newPluginVectorState({ ...COLLECTION, model: MODEL, dimension: 2, state: PluginDataVectorState.Migrating, activeGeneration: 1, buildingGeneration: 2 }),
      );
      expect(await uow.pluginVectors.getState(COLLECTION)).toMatchObject({ state: "migrating", activeGeneration: 1, buildingGeneration: 2, model: MODEL, dimension: 2 });
    });

    test("the work queue lists records never embedded, changed since, or embedded with another model", async () => {
      const uow = await open();
      await uow.pluginData.create(KEY, "a", { n: 1 });
      await uow.pluginData.create(KEY, "b", { n: 1 });
      const queue = async (model = MODEL) => (await uow.pluginVectors.listUnembedded(COLLECTION, { model, limit: 10 })).map((one) => one.record.id);
      expect(await queue()).toEqual(["a", "b"]);
      await uow.pluginVectors.markEmbedded(KEY, [{ id: "a", hash: "h" }, { id: "b", hash: "h" }], MODEL, new Date(Date.now() + 60_000));
      expect(await queue()).toEqual([]);
      expect(await queue("other")).toEqual(["a", "b"]);
      expect((await uow.pluginVectors.listUnembedded(COLLECTION, { model: "other", limit: 1 })).length).toBe(1);
    });
  });
}

rules("brute force", async () => fresh().uow, true);

// pgvector needs the `pgvector/pgvector` image through Docker (or PGVECTOR_URL): without either it is skipped.
const server = await pgvectorServer();
afterAll(async () => await server?.stop());
if (server === null) {
  console.warn("PluginVectors: pgvector skipped, Docker is not reachable (set PGVECTOR_URL to a pgvector server to run it)");
} else {
  rules("pgvector", async () => await pgvectorUnit(server, new ManualClock(at(0)), [2]), false);
}
