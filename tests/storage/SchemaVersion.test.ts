import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";

import { SCHEMA_VERSION, SchemaTooNewError, preflightSchema } from "@agent-harness/storage";
import { openStorage } from "@agent-harness/storage/Storage";

setDefaultTimeout(30_000); // the first open loads the storage driver
const dir = mkdtempSync(join(tmpdir(), "agh-schemaver-"));
afterAll(() => {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // left for the OS temp cleanup
  }
});

const versionsOf = (file: string): number[] => {
  const db = new Database(file, { readonly: true });
  try {
    return (db.query("select version from schema_version order by version").all() as { version: number }[]).map((row) => row.version);
  } finally {
    db.close();
  }
};

const make = async (scheme: string, name: string): Promise<string> => {
  const file = join(dir, `${scheme}-${name}.db`).replaceAll("\\", "/");
  const store = await openStorage(`${scheme}:${file}`, {});
  await store.createSchema();
  await store.close();
  return file;
};

describe.each(["sqlite", "libsql"])("schema version on %s", (scheme) => {
  test("a fresh store is stamped with the build version", async () => {
    expect(versionsOf(await make(scheme, "fresh"))).toEqual([SCHEMA_VERSION]);
  });

  test("a newer store is refused, and opens with allowDowngrade keeping its version", async () => {
    const file = await make(scheme, "newer");
    const db = new Database(file);
    db.run(`insert into schema_version (version, build_id, applied_at) values (${SCHEMA_VERSION + 1}, null, 'x')`);
    db.close();
    const refused = await openStorage(`${scheme}:${file}`, {});
    await expect(refused.createSchema()).rejects.toBeInstanceOf(SchemaTooNewError);
    await refused.close();
    const allowed = await openStorage(`${scheme}:${file}`, { allowDowngrade: true });
    await allowed.createSchema();
    await allowed.close();
    expect(versionsOf(file)).toEqual([SCHEMA_VERSION, SCHEMA_VERSION + 1]);
  });

  test("the dry plan lists the missing columns and changes nothing; an old store reads as null", async () => {
    const file = await make(scheme, "old");
    const old = new Database(file);
    old.run("alter table session_turns drop column job_id");
    old.run("alter table session_turns drop column trigger");
    old.run("drop table schema_version");
    old.close();
    const store = await openStorage(`${scheme}:${file}`, {});
    const plan = await preflightSchema(store);
    await store.close();
    expect(plan?.storedVersion).toBeNull();
    expect(plan?.buildVersion).toBe(SCHEMA_VERSION);
    expect(plan?.addedColumns).toEqual(expect.arrayContaining([{ table: "session_turns", column: "trigger" }, { table: "session_turns", column: "job_id" }]));
    const check = new Database(file, { readonly: true });
    const columns = (check.query("pragma table_info(session_turns)").all() as { name: string }[]).map((c) => c.name);
    const tables = (check.query("select name from sqlite_master where name = 'schema_version'").all() as unknown[]).length;
    check.close();
    expect(columns).not.toContain("trigger");
    expect(tables).toBe(0);
  });
});
