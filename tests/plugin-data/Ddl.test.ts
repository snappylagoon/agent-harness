import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiErrorCode, PLUGIN_TABLE_FIXED_COLUMNS, planTable } from "@agent-harness/core";
import type { DdlDialect, PluginTablePlanInput } from "@agent-harness/core";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { dataOf } from "@agent-harness/plugin-data";
import type { Context } from "@agent-harness/kernel";

// The table tier (docs/PLUGIN_DATA.md): the DDL per dialect, and one real round trip on libSQL.

const TABLE = "plg_notes__note";
const fields = { title: { type: "text" }, n: { type: "int" }, ok: { type: "bool" }, meta: { type: "json" }, at: { type: "time" } } as const;
const have = [...PLUGIN_TABLE_FIXED_COLUMNS, ...Object.keys(fields)];

const plan = (dialect: DdlDialect, over: Partial<PluginTablePlanInput> & { fields?: Record<string, unknown> }) =>
  planTable({
    dialect,
    plugin: over.plugin ?? "notes",
    manifest: { name: "note", fields: (over.fields ?? fields) as never },
    existing: over.existing === undefined ? null : over.existing,
    ...(over.migrations === undefined ? {} : { migrations: over.migrations }),
  });
const joined = (p: ReturnType<typeof plan>): string => (p.ok ? p.statements.join(";\n") : p.message);

describe("table tier DDL", () => {
  const cases: ReadonlyArray<{ name: string; over: Parameters<typeof plan>[1]; ok: boolean; sqlite: string[]; postgres: string[] }> = [
    {
      name: "create",
      over: {},
      ok: true,
      sqlite: [`create table if not exists "${TABLE}"`, '"n" integer', '"ok" integer', '"meta" text', '"at" text', 'primary key ("tenant", "scope_kind", "scope_id", "id")'],
      postgres: [`create table if not exists "${TABLE}"`, '"n" bigint', '"ok" boolean', '"meta" jsonb', '"at" timestamptz'],
    },
    { name: "add column", over: { existing: have.filter((c) => c !== "n"), fields }, ok: true, sqlite: [`alter table "${TABLE}" add column "n" integer`], postgres: [`alter table "${TABLE}" add column "n" bigint`] },
    {
      name: "add index",
      over: { existing: have, fields: { ...fields, title: { type: "text", index: true } } },
      ok: true,
      sqlite: ['create index if not exists "ix_', '("tenant", "scope_kind", "scope_id", "title") where "deleted_at" is null'],
      postgres: ['create index if not exists "ix_'],
    },
    { name: "unique", over: { existing: have, fields: { ...fields, title: { type: "text", unique: true } } }, ok: true, sqlite: ['create unique index if not exists "ux_'], postgres: ['create unique index if not exists "ux_'] },
    { name: "removed field refused", over: { existing: [...have, "gone"] }, ok: false, sqlite: ["drop_field"], postgres: ["drop_field"] },
    {
      name: "drop_field migration",
      over: { existing: [...have, "gone"], migrations: [{ version: 2, up: [{ op: "drop_field", field: "gone" }] }] },
      ok: true,
      sqlite: [`alter table "${TABLE}" drop column "gone"`],
      postgres: [`alter table "${TABLE}" drop column "gone"`],
    },
    { name: "63-byte name refused", over: { plugin: "a-very-long-plugin-name-that-goes-past-the-limit-of-the-table-name" }, ok: false, sqlite: ["bytes"], postgres: ["bytes"] },
    { name: "bad identifier refused", over: { fields: { 'bad"; drop table x; --': { type: "text" } } }, ok: false, sqlite: ["not a column name"], postgres: ["not a column name"] },
    { name: "reserved name refused", over: { fields: { version: { type: "int" } } }, ok: false, sqlite: ["reserved"], postgres: ["reserved"] },
  ];
  for (const dialect of ["sqlite", "postgres"] as const) {
    for (const c of cases) {
      test(`${dialect}: ${c.name}`, () => {
        const result = plan(dialect, c.over);
        expect(result.ok).toBe(c.ok);
        for (const part of c[dialect]) {
          expect(joined(result)).toContain(part);
        }
      });
    }
  }
});

const dir = mkdtempSync(join(tmpdir(), "plugin-table-"));
const hosts: IHost[] = [];
afterAll(async () => {
  await Promise.all(hosts.map((host) => host.dispose()));
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // a file the OS still holds
  }
});

async function open() {
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/System" },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/t.db` } },
      { id: "data", module: "@agent-harness/plugin-data/Data", options: {} },
    ] as never,
    loops: { recovery: false },
  } as never);
  hosts.push(host);
  return dataOf(host.kernel.root as unknown as Context);
}

const manifest = (extra: Record<string, unknown> = {}) => ({
  name: "note",
  tier: "table",
  scopes: ["user"],
  schema_version: 1,
  schema: { type: "object", properties: { title: { type: "string" }, n: { type: "integer" } } },
  fields: { title: { type: "text", index: true }, n: { type: "int" } },
  ...extra,
});
const scope = { kind: "user", id: "u1" };

describe("a table-tier collection", () => {
  test("create, get, list with a filter, update with a version check, delete", async () => {
    const data = await open();
    const notes = await data.collection("notes", manifest());
    const a = await notes.create({ title: "alpha", n: 1 }, { scope, id: "a" });
    await notes.create({ title: "beta", n: 2 }, { scope, id: "b" });
    expect((await notes.get("a", [scope]))?.data).toEqual({ title: "alpha", n: 1 });
    const page = await notes.list({ scopes: [scope], filter: { field: "n", op: "gt", value: 1 } });
    expect(page.rows.map((r) => r.id)).toEqual(["b"]);
    expect(await notes.count([scope])).toBe(2);
    const next = await notes.update("a", { title: "alpha2", n: 5 }, { scope, expectedVersion: a.version });
    expect(next.version).toBe(2);
    const stale = await notes.update("a", { title: "x", n: 6 }, { scope, expectedVersion: 1 }).catch((e: { code?: string }) => e.code);
    expect(stale).toBe(AiErrorCode.VersionConflict);
    expect(await notes.delete("b", { scope })).toBe(true);
    expect(await notes.count([scope])).toBe(1);
    expect((await notes.events({ afterSeq: 0 })).events.map((e) => e.op)).toEqual(["create", "create", "update", "delete"]);
  }, 60_000);
});
