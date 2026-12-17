import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { AiErrorCode, PluginDataVectorState as S } from "@agent-harness/core";
import { PluginVectorPort, VectorDrain, VectorQueryMode, dataOf, rrf } from "@agent-harness/plugin-data";
import type { TextEmbedder, VectorSpec } from "@agent-harness/plugin-data";
import { storageOf } from "@agent-harness/plugin-storage/Storage";
import type { Context } from "@agent-harness/kernel";

// The vector port and the per-collection drain over a real libSQL file (brute-force adapter), with a fake embedder: no live model.

const dir = mkdtempSync(join(tmpdir(), "plugin-vec-"));
let host: IHost | undefined;
afterAll(async () => {
  await host?.dispose();
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // a file the OS still holds
  }
});

const scope = { kind: "user", id: "u1" };
const spec = (extra: Partial<VectorSpec> = {}): VectorSpec => ({ model: "m1", dimension: 4, metric: "cosine", ...extra });

/** A deterministic vector: the words hashed into `dim` buckets. `skew` makes a model that answers a wrong size. */
const fake = (dim: number, skew = 0): TextEmbedder => ({
  maxAttempts: 2,
  batch: 8,
  embed: async (texts) =>
    texts.map((text) => {
      const v = new Array<number>(dim + skew).fill(0);
      for (const word of text.toLowerCase().split(/\W+/).filter(Boolean)) {
        v[[...word].reduce((a, c) => a + c.charCodeAt(0), 0) % dim]! += 1;
      }
      return v;
    }),
});

const manifest = (name: string, vector: Record<string, unknown>) => ({
  name,
  scopes: ["user"],
  schema_version: 1,
  schema: { type: "object", properties: { text: { type: "string" } } },
  fields: { text: { type: "text" }, vec: { type: "vector" } },
  vector: { field: "vec", from: "text", model: "m1", dimension: 4, metric: "cosine", ...vector },
});

async function setup(name: string, vector: Record<string, unknown> = {}) {
  const dataDir = dir.replaceAll("\\", "/");
  host ??= await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/System" },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dataDir}/v.db` } },
      { id: "data", module: "@agent-harness/plugin-data/Data", options: {} },
    ] as never,
    loops: { recovery: false },
  } as never);
  const ctx = host.kernel.root as unknown as Context;
  const collection = await dataOf(ctx).collection("p", manifest(name, vector));
  const open = () => storageOf(ctx).unitOfWork();
  const mine = { current: fake(4) };
  const common = { plugin: "p", collection: name, from: "text", open, tenant: () => "default", embedder: () => mine.current };
  const port = new PluginVectorPort(common);
  const drain = new VectorDrain(port, common);
  const count = async (generation: number) => {
    const uow = await open();
    try {
      return await uow.pluginVectors.countGeneration({ tenant: "default", plugin: "p", collection: name }, generation);
    } finally {
      await uow[Symbol.asyncDispose]();
    }
  };
  return { collection, port, drain, mine, count };
}

const code = async (work: Promise<unknown>) => {
  try {
    await work;
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return undefined;
};

describe("rrf", () => {
  test.each([
    { lists: [["a", "b"], ["b", "c"]], top: "b" },
    { lists: [["a"], ["b"]], top: "a" },
    { lists: [["a", "b", "c"]], top: "a" },
  ])("fuses $lists", ({ lists, top }) => {
    expect(rrf(lists)[0]).toBe(top);
  });
});

describe("plugin vectors", () => {
  test.each([
    { metric: "cosine", top: "a" },
    { metric: "dot", top: "b" },
    { metric: "l2", top: "a" },
  ])("ranks by $metric", async ({ metric, top }) => {
    const t = await setup(`rank-${metric}`, { metric, dimension: 2 });
    const vectors: Record<string, number[]> = { a: [1, 0], b: [3, 3], c: [0, 1] };
    for (const [id, vector] of Object.entries(vectors)) {
      await t.collection.create({ text: id }, { scope, id });
    }
    t.mine.current = { maxAttempts: 2, batch: 8, embed: async (texts) => texts.map((text) => vectors[text] as number[]) };
    expect((await t.drain.run()).ready).toBe(true);
    const found = await t.port.query({ mode: VectorQueryMode.Vector, vector: [1, 0.1], k: 3, scopes: [scope] });
    expect(found.hits[0]?.id).toBe(top);
    expect(found).toMatchObject({ truncated: false, scanned: 3, generation: 1 });
  });

  test("a model change keeps the old generation serving until the backfill ends, then swaps once", async () => {
    const t = await setup("gen");
    for (const text of ["apple pie", "banana split"]) {
      await t.collection.create({ text }, { scope, id: text });
    }
    expect((await t.drain.run()).ready).toBe(true);
    expect(await t.count(1)).toBe(2);
    const migrating = await t.port.migrate(spec({ model: "m2" }));
    expect(migrating).toMatchObject({ state: S.Migrating, activeGeneration: 1, buildingGeneration: 2 });
    expect((await t.port.query({ mode: VectorQueryMode.Vector, text: "apple", k: 1, scopes: [scope] })).generation).toBe(1);
    expect((await t.drain.run()).ready).toBe(true);
    expect(await t.port.status()).toMatchObject({ state: S.Ready, activeGeneration: 2, buildingGeneration: null });
    expect([await t.count(1), await t.count(2)]).toEqual([0, 2]);
    expect((await t.port.query({ mode: VectorQueryMode.Hybrid, text: "apple", k: 1, scopes: [scope] })).hits[0]?.id).toBe("apple pie");
  });

  test("a vector of another size is refused, a failed build keeps serving, retry recovers", async () => {
    const t = await setup("fail");
    await t.collection.create({ text: "one two" }, { scope, id: "r1" });
    expect(await code(t.port.upsert("r1", scope, [1, 2]))).toBe(AiErrorCode.VectorDimensionMismatch);
    expect((await t.drain.run()).ready).toBe(true);
    await t.port.migrate(spec({ model: "m2" }));
    t.mine.current = fake(4, 1);
    expect(await t.drain.run()).toMatchObject({ state: S.Failed, ready: false });
    expect(await t.port.status()).toMatchObject({ state: S.Failed, activeGeneration: 1 });
    expect((await t.port.query({ mode: VectorQueryMode.Vector, text: "one", k: 1, scopes: [scope] })).generation).toBe(1);
    await t.port.retry();
    t.drain.retry();
    t.mine.current = fake(4);
    expect(await t.drain.run()).toMatchObject({ state: S.Ready, ready: true });
  });
});
