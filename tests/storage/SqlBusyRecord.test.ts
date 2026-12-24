import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HostLogKind, configureHostLog, flushHostLog, resetHostLogForTests } from "@agent-harness/core/HostLog";
import { type BusyContext, type RawConnection, beginPolicy, wrapBegin } from "@agent-harness/storage/orm/mikro/Begin";

const dirs: string[] = [];
const fresh = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "busy-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  resetHostLogForTests();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const busyError = (): Error => Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" });

/** A connection whose `begin immediate` answers busy for `busyMs`, then succeeds. */
const contended = (busyMs: number): RawConnection => {
  const until = performance.now() + busyMs;
  return {
    executeQuery: async () => {
      if (performance.now() < until) throw busyError();
      return {};
    },
  };
};

const records = (dir: string): Record<string, unknown>[] => {
  flushHostLog();
  return readFileSync(join(dir, "host.log"), "utf8").trim().split("\n")
    .map((text) => JSON.parse(text) as Record<string, unknown>)
    .filter((line) => line["kind"] === HostLogKind.SqlBusy);
};

describe("the sql_busy record of a contended begin", () => {
  test.each([
    { outcome: "begun", busyMs: 40, limitMs: 2000 },
    { outcome: "gave_up", busyMs: 10_000, limitMs: 60 },
  ])("$outcome: carries the connection, the recoveries, the holder, the WAL size and the upkeep flag", async ({ outcome, busyMs, limitMs }) => {
    const dir = fresh();
    configureHostLog({ dir, flushMs: 1 });
    const path = join(dir, "agent.db");
    writeFileSync(`${path}-wal`, "x".repeat(1234));
    const context: BusyContext = {
      path,
      holder: () => ({ label: "turn.start", heldMs: 12.4, sqlMs: 5.2, awaitMs: 7.2 }),
      upkeepRunning: () => true,
    };
    const connection = contended(busyMs);
    wrapBegin(connection, beginPolicy({ busyMs: limitMs }, context));
    const result = await connection.executeQuery({ sql: "begin" }).catch((error: unknown) => error);
    expect(result instanceof Error).toBe(outcome === "gave_up");
    const [line] = records(dir);
    expect(line).toMatchObject({
      phase: "begin",
      outcome,
      recovered: 0,
      walBytes: 1234,
      upkeepRunning: true,
      holder: "turn.start",
      holderHeldMs: 12,
      holderSqlMs: 5,
      holderAwaitMs: 7,
    });
    expect(line!["connection"]).toBeGreaterThan(0);
    expect(line!["retries"]).toBeGreaterThan(0);
  });

  test("recoveries during the wait are counted", async () => {
    const dir = fresh();
    configureHostLog({ dir, flushMs: 1 });
    const connection = contended(30);
    const base = connection.executeQuery;
    wrapBegin(connection, beginPolicy({ busyMs: 2000 }), { recover: async () => base });
    await connection.executeQuery({ sql: "begin" });
    const [line] = records(dir);
    expect(line!["recovered"]).toBeGreaterThan(0);
    expect(line!["walBytes"]).toBeUndefined();
  });
});
