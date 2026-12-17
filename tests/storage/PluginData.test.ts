import { describe, expect, test } from "bun:test";

import { AiErrorCode, parsePluginFilter, parsePluginOrder } from "@agent-harness/core";
import { newPluginFile, newPluginMigration } from "@agent-harness/sessions/records/index";
import type { PluginDataKey } from "@agent-harness/sessions/repositories/index";
import { fresh } from "../db/support";

// The plugin data ledger and document tier (docs/PLUGIN_DATA.md, docs/STORAGE.md) on the store the tests run on
// (libSQL, SQLite or PostgreSQL, chosen by STORAGE_URL): one behaviour each.

const KEY: PluginDataKey = { tenant: "t1", plugin: "notes", collection: "note", scopeKind: "user", scopeId: "u1" };

describe("the plugin document tier", () => {
  test("a create is read back at version 1, and a second create with the same id is a conflict", async () => {
    const { uow } = fresh();
    expect(await uow.pluginData.create(KEY, "a", { title: "one" })).toMatchObject({ id: "a", version: 1, data: { title: "one" } });
    expect(await uow.pluginData.get(KEY, "a")).toMatchObject({ version: 1, data: { title: "one" } });
    expect(await uow.pluginData.create(KEY, "a", {})).toBeNull();
  });

  test("an update is compare-and-set on the version", async () => {
    const { uow } = fresh();
    await uow.pluginData.create(KEY, "a", { n: 1 });
    const cases: readonly [number, number | null][] = [[1, 2], [1, null], [2, 3]];
    for (const [expected, version] of cases) {
      const updated = await uow.pluginData.update(KEY, "a", { n: expected + 10 }, expected);
      expect(updated?.version ?? null).toBe(version);
    }
  });

  test("a delete is soft: get and list omit the row, and a create revives it", async () => {
    const { uow } = fresh();
    await uow.pluginData.create(KEY, "a", { n: 1 });
    expect(await uow.pluginData.delete(KEY, "a")).toBe(true);
    expect(await uow.pluginData.delete(KEY, "a")).toBe(false);
    expect(await uow.pluginData.get(KEY, "a")).toBeNull();
    expect(await uow.pluginData.list(KEY, { limit: 10 })).toEqual([]);
    expect(await uow.pluginData.create(KEY, "a", { n: 2 })).toMatchObject({ data: { n: 2 }, deletedAt: null });
    expect((await uow.pluginData.list(KEY, { limit: 10 })).map((row) => row.id)).toEqual(["a"]);
  });

  test("the same id in another scope, plugin or tenant never collides or leaks", async () => {
    const { uow } = fresh();
    const others: readonly PluginDataKey[] = [
      { ...KEY, scopeKind: "project", scopeId: "p1" },
      { ...KEY, scopeId: "u2" },
      { ...KEY, plugin: "tasks" },
      { ...KEY, tenant: "t2" },
    ];
    await uow.pluginData.create(KEY, "a", { from: "base" });
    for (const [index, key] of others.entries()) {
      expect(await uow.pluginData.get(key, "a")).toBeNull();
      expect(await uow.pluginData.create(key, "a", { from: index })).toMatchObject({ version: 1, data: { from: index } });
    }
    expect((await uow.pluginData.get(KEY, "a"))?.data).toEqual({ from: "base" });
    expect(await uow.pluginData.list(KEY, { limit: 10 })).toHaveLength(1);
  });
});

describe("the plugin migration ledger", () => {
  test("the same checksum twice is a no-op; another checksum is a mismatch", async () => {
    const { uow } = fresh();
    const migration = newPluginMigration({ tenant: "t1", plugin: "notes", collection: "note", version: 1, checksum: "abc" });
    await uow.pluginData.recordMigration(migration);
    await uow.pluginData.recordMigration(migration);
    expect(await uow.pluginData.listMigrations("t1", "notes", "note")).toHaveLength(1);
    await expect(uow.pluginData.recordMigration({ ...migration, checksum: "other" })).rejects.toMatchObject({ code: AiErrorCode.ChecksumMismatch });
  });
});

describe("the plugin document query", () => {
  const MANIFEST = { fields: { title: { type: "text" }, n: { type: "int" }, done: { type: "bool" } } };
  const seed = async (uow: ReturnType<typeof fresh>["uow"]) => {
    await uow.pluginData.create(KEY, "a", { title: "alpha", n: 1, done: true });
    await uow.pluginData.create(KEY, "b", { title: "beta", n: 2, done: false });
    await uow.pluginData.create(KEY, "c", { title: "Alps", n: 3 });
  };
  const filters: readonly [string, unknown, string[]][] = [
    ["eq", { field: "n", op: "eq", value: 2 }, ["b"]],
    ["ne", { field: "n", op: "ne", value: 2 }, ["a", "c"]],
    ["range", { field: "n", op: "gte", value: 2 }, ["b", "c"]],
    ["in", { field: "title", op: "in", value: ["alpha", "Alps"] }, ["a", "c"]],
    ["prefix is case sensitive", { field: "title", op: "prefix", value: "al" }, ["a"]],
    ["exists", { field: "done", op: "exists" }, ["a", "b"]],
    ["bool", { field: "done", op: "eq", value: true }, ["a"]],
    ["or, not", { or: [{ field: "n", op: "eq", value: 1 }, { not: { field: "n", op: "lt", value: 3 } }] }, ["a", "c"]],
  ];
  test.each(filters)("filter %s", async (_name, raw, ids) => {
    const { uow } = fresh();
    await seed(uow);
    const parsed = parsePluginFilter(raw, MANIFEST as never);
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
    const page = await uow.pluginData.query([KEY], { filter: parsed.value, limit: 10 });
    expect(page.rows.map((row) => row.id)).toEqual(ids);
    expect(await uow.pluginData.count([KEY], parsed.value)).toBe(ids.length);
  });

  test("order and cursor page through the rows", async () => {
    const { uow } = fresh();
    await seed(uow);
    const order = parsePluginOrder([{ field: "n", dir: "desc" }], MANIFEST as never);
    if (!order.ok) throw new Error("order");
    const first = await uow.pluginData.query([KEY], { order: order.value, limit: 2 });
    expect(first.rows.map((row) => row.id)).toEqual(["c", "b"]);
    const second = await uow.pluginData.query([KEY], { order: order.value, limit: 2, after: first.nextCursor! });
    expect(second.rows.map((row) => row.id)).toEqual(["a"]);
    expect(second.nextCursor).toBeNull();
  });

  test("a query over several scopes: the later key wins, and the filter never widens the scope", async () => {
    const { uow } = fresh();
    const project = { ...KEY, scopeKind: "project", scopeId: "p1" };
    await uow.pluginData.create(KEY, "a", { n: 1 });
    await uow.pluginData.create(KEY, "b", { n: 1 });
    await uow.pluginData.create(project, "a", { n: 2 });
    await uow.pluginData.create({ ...KEY, scopeId: "u2" }, "z", { n: 1 });
    const page = await uow.pluginData.query([KEY, project], { limit: 10 });
    expect(page.rows.map((row) => [row.id, row.scopeKind])).toEqual([["a", "project"], ["b", "user"]]);
    expect(await uow.pluginData.count([KEY, project])).toBe(2);
  });

  test("upsert creates, then replaces with version plus 1, and usage counts live rows of all scopes", async () => {
    const { uow } = fresh();
    expect(await uow.pluginData.upsert(KEY, "a", { n: 1 })).toMatchObject({ version: 1 });
    expect(await uow.pluginData.upsert(KEY, "a", { n: 2 })).toMatchObject({ version: 2, data: { n: 2 } });
    expect((await uow.pluginData.get(KEY, "a"))?.data).toEqual({ n: 2 });
    await uow.pluginData.upsert({ ...KEY, scopeKind: "project", scopeId: "p1" }, "b", { n: 3 });
    await uow.pluginData.upsert(KEY, "gone", { n: 4 });
    await uow.pluginData.delete(KEY, "gone");
    const usage = await uow.pluginData.usage(KEY);
    expect(usage.rows).toBe(2);
    expect(usage.bytes).toBeGreaterThan(0);
  });
});

describe("the plugin file metadata", () => {
  const file = (key: PluginDataKey, recordId: string, field: string, sha256: string, bytes: number) => newPluginFile({ ...key, recordId, field, sha256, bytes, name: `${sha256}.txt` });

  test("put, dedupe, list, delete, usage counting a shared hash once, referenced hashes and purge", async () => {
    const { uow } = fresh();
    const repo = uow.pluginData;
    const first = await repo.putFile(file(KEY, "a", "cover", "h1", 10));
    expect((await repo.putFile(file(KEY, "a", "cover", "h1", 10))).createdAt).toEqual(first.createdAt);
    await repo.putFile(file(KEY, "a", "extra", "h1", 10));
    await repo.putFile(file(KEY, "b", "cover", "h2", 5));
    expect((await repo.listFiles(KEY, "a")).map((f) => f.field).sort()).toEqual(["cover", "extra"]);
    expect(await repo.listFiles(KEY, "a", "cover")).toHaveLength(1);
    expect(await repo.fileUsage(KEY)).toEqual({ files: 2, bytes: 15 });
    expect([...(await repo.referencedHashes(KEY))].sort()).toEqual(["h1", "h2"]);
    expect(await repo.deleteFile(KEY, "a", "extra", "h1")).toBe(true);
    expect(await repo.deleteFile(KEY, "a", "extra", "h1")).toBe(false);
    expect(await repo.deleteFilesOfRecord(KEY, "b")).toBe(1);
    expect([...(await repo.referencedHashes(KEY))]).toEqual(["h1"]);
    await repo.purge(KEY);
    expect(await repo.fileUsage(KEY)).toEqual({ files: 0, bytes: 0 });
  });
});
