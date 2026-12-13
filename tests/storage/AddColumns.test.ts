import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "bun:test";

import { openStorage } from "@agent-harness/storage/Storage";

// A store made by an older build has the tables but not the columns a newer build added (`session_turns.trigger` and `job_id`):
// the first turn then failed with "internal error". Opening the store adds the missing columns and keeps the rows.

const dir = mkdtempSync(join(tmpdir(), "agh-columns-"));
afterAll(() => {
  // Windows keeps a store file open a moment after `close`: the folder is a temp one, so a leftover is harmless.
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // left for the OS temp cleanup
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
