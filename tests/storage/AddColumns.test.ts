import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "bun:test";

import { openStorage } from "@agent-harness/storage/Storage";


const dir = mkdtempSync(join(tmpdir(), "agh-columns-"));
afterAll(() => {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
  }
});

const columnsOf = (file: string, table: string): string[] => {
  const db = new Database(file, { readonly: true });
  try {
    return (db.query(`pragma table_info(${table})`).all() as { name: string }[]).map((column) => column.name);
  } finally {
    db.close();
  }
};

describe("opening a store made by an older build", () => {
  test.each([
    ["sqlite", "sqlite"],
    ["libsql", "libsql"],
  ])("%s: the columns added later are added, the others are left", async (_name, scheme) => {
    const file = join(dir, `${scheme}.db`).replaceAll("\\", "/");
    const first = await openStorage(`${scheme}:${file}`, {});
    await first.createSchema();
    await first.close();
    const old = new Database(file);
    old.run("alter table session_turns drop column job_id");
    old.run("alter table session_turns drop column trigger");
    old.close();
    expect(columnsOf(file, "session_turns")).not.toContain("trigger");

    const again = await openStorage(`${scheme}:${file}`, {});
    await again.createSchema();
    await again.close();
    expect(columnsOf(file, "session_turns")).toEqual(expect.arrayContaining(["trigger", "job_id", "state"]));
  });
});
