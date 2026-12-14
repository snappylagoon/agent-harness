import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";

import { consumerRows } from "@agent-harness/api/ConsumerPlugins";
import { PreflightNotToleratedError, preflight } from "@agent-harness/api/Preflight";
import { serve } from "@agent-harness/api/Serve";
import { SCHEMA_VERSION } from "@agent-harness/storage";
import { openStorage } from "@agent-harness/storage/Storage";

// `--check` runs the startup migration on a copy and reports it; the real database is never written (docs/API_SERVER.md "Lifecycle").

setDefaultTimeout(60_000);
const dir = mkdtempSync(join(tmpdir(), "agh-preflight-test-"));
afterAll(() => {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // a temp folder: left for the OS
  }
});
afterEach(() => {
  delete process.env["AGENT_HARNESS_ALLOW_DOWNGRADE"];
});
test.each([undefined, "postgres://synthetic.invalid/fixture", "libsql://synthetic.invalid/fixture", "sqlite::memory:"])("unsupported preflight %s is refused without network access", async (url) => {
  expect(await preflight(url, false)).toMatchObject({ database: "unsupported", old_build_tolerates: false, stored_version: null });
});

const sha = (file: string): string => createHash("sha256").update(readFileSync(file)).digest("hex");

/** A store of `scheme` in its own data folder, made by "an older build" (two columns missing) or stamped newer. */
async function make(scheme: string, kind: "old" | "newer" | "missing"): Promise<{ data: string; file: string; extras: Parameters<typeof serve>[3] }> {
  const data = mkdtempSync(join(dir, `${scheme}-${kind}-`));
  const file = join(data, "agent.db").replaceAll("\\", "/");
  if (kind !== "missing") {
    const store = await openStorage(`${scheme}:${file}`, {});
    await store.createSchema();
    await store.close();
    const db = new Database(file);
    if (kind === "old") {
      db.run("alter table session_turns drop column job_id");
      db.run("alter table session_turns drop column trigger");
      db.run("drop table schema_version");
    } else {
      db.run(`insert into schema_version (version, build_id, applied_at) values (${SCHEMA_VERSION + 1}, null, 'x')`);
    }
    db.close();
  }
  const rows = consumerRows(data).map((row) => (row["id"] === "storage" ? { ...row, options: { url: `${scheme}:${file}` } } : row));
  return { data, file, extras: { defaultAgentModel: "fake:scripted", defaultPlugins: () => rows as never } };
}

async function check(args: string[], extras: Parameters<typeof serve>[3], data: string): Promise<Record<string, unknown>> {
  const lines: string[] = [];
  await serve(["--check", "--data", data, ...args], {}, (line) => lines.push(line), extras).catch((error: unknown) => {
    if (!(error instanceof PreflightNotToleratedError)) {
      throw error;
    }
  });
  expect(lines).toHaveLength(1);
  return JSON.parse(lines[0]!) as Record<string, unknown>;
}

describe.each(["sqlite", "libsql"])("--check on %s", (scheme) => {
  test("an old store: the added columns are listed, tolerated, and the file is untouched", async () => {
    const { data, file, extras } = await make(scheme, "old");
    const before = sha(file);
    const report = await check([], extras, data);
    expect(report).toMatchObject({ event: "preflight", stored_version: null, build_version: SCHEMA_VERSION, downgrade_refused: false, old_build_tolerates: true });
    expect(report["added_columns"]).toEqual(expect.arrayContaining([{ table: "session_turns", column: "trigger" }, { table: "session_turns", column: "job_id" }]));
    expect(sha(file)).toBe(before);
  });

  test("a newer store is refused and not tolerated; the file is untouched", async () => {
    const { data, file, extras } = await make(scheme, "newer");
    const before = sha(file);
    expect(await check([], extras, data)).toMatchObject({ stored_version: SCHEMA_VERSION + 1, downgrade_refused: true, old_build_tolerates: false });
    expect(sha(file)).toBe(before);
  });

  test("a missing store reads as fresh: every table added, tolerated, nothing created", async () => {
    const { data, file, extras } = await make(scheme, "missing");
    const report = await check([], extras, data);
    expect(report).toMatchObject({ stored_version: null, old_build_tolerates: true });
    expect((report["added_tables"] as string[]).length).toBeGreaterThan(5);
    expect(existsSync(file)).toBe(false);
  });

  test("a normal start refuses a newer store unless --allow-downgrade", async () => {
    const { data, extras } = await make(scheme, "newer");
    const env = { AGENT_HARNESS_LAUNCH_TOKEN: "launch-token-for-the-test" };
    await expect(serve(["--data", data, "--port", "0"], env, () => undefined, extras)).rejects.toThrow(/newer than this build/);
    const started = await serve(["--data", data, "--port", "0", "--allow-downgrade"], env, () => undefined, extras);
    await started?.server.stop();
    expect(started).not.toBeNull();
  });
});
