/**
 * Probe for the `sql_busy` write-lock holder (plan row b8, docs/specs/investigations/2026-12-23-database-speed.md 3.4).
 *
 * Uses only an isolated temp data dir (os.tmpdir()), the real storage factory of both file drivers (libsql, sqlite), and the mock-free
 * storage API (no model, no network). Each scenario prints one line: the measured wait and which candidate it matches.
 *   bun scripts/probe-sql-busy.ts
 * Exit code 0: all steps ran. Non-zero: a step went stale (prints `STALE: <step>`) or threw.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { setPriority, tmpdir } from "node:os";
import { join } from "node:path";

import { HostLogKind, configureHostLog, flushHostLog, resetHostLogForTests } from "@agent-harness/core/HostLog";
import type { MikroStorage } from "@agent-harness/storage/orm/mikro/Storage";
import type { MikroUnit } from "@agent-harness/storage/orm/mikro/Unit";
import { openStorage } from "@agent-harness/storage/Storage";

const STEP_TIMEOUT_MS = 60_000;
const SLOW_MS = 200;

const root = mkdtempSync(join(tmpdir(), "probe-sql-busy-"));
try { setPriority(10); } catch { /* keep the default priority */ }
configureHostLog({ dir: root, flushMs: 1 });

async function step<T>(name: string, work: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stale = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      console.log(`STALE: ${name}`);
      reject(new Error(`STALE: ${name}`));
      process.exit(2);
    }, STEP_TIMEOUT_MS);
  });
  try {
    return await Promise.race([work(), stale]);
  } finally {
    clearTimeout(timer);
  }
}

const busyLines = (): Record<string, unknown>[] => {
  flushHostLog();
  try {
    return readFileSync(join(root, "host.log"), "utf8").trim().split("\n").filter(Boolean)
      .map((text) => JSON.parse(text) as Record<string, unknown>).filter((line) => line["kind"] === HostLogKind.SqlBusy);
  } catch { return []; }
};

const open = async (driver: string, file: string, busyMs: number): Promise<MikroStorage> =>
  await openStorage(`${driver}:${file.replaceAll("\\", "/")}`, { busyMs }) as MikroStorage;

const unitOf = async (storage: MikroStorage, label: string): Promise<MikroUnit> => (await storage.unitOfWork(label) as unknown as { unit: MikroUnit }).unit;

const write = (unit: MikroUnit, id: number) =>
  unit.use(async (em) => { await em.execute(`insert into probe_t (id, v) values (${id}, 'x')`); });

async function scenarios(driver: string): Promise<void> {
  const file = join(root, `${driver}.db`);
  const a = await open(driver, file, 5000);
  await a.createSchema();
  await a.mikro.em.getConnection().execute("create table if not exists probe_t (id integer primary key, v text)");
  const b = await open(driver, file, 5000);
  const c = await open(driver, file, 5000);
  const quick = await open(driver, file, 300);
  let id = 0;
  try {
    // (a) writer A holds a write transaction, writer B (second connection) begins.
    const before = busyLines().length;
    const holderA = await unitOf(a, "probe.a");
    await write(holderA, ++id);
    const unitB = await unitOf(b, "probe.b");
    const startedB = performance.now();
    const waiting = write(unitB, ++id);
    await Bun.sleep(400);
    await holderA.commit();
    await waiting;
    await unitB.commit();
    const waitB = Math.round(performance.now() - startedB);
    const lines = busyLines().slice(before);
    const last = lines[lines.length - 1];
    console.log(`[${driver}] (a) second connection begins while A holds the write lock: waited ${waitB} ms, sql_busy lines ${lines.length}, ` +
      `retries ${String(last?.["retries"])}, recovered ${String(last?.["recovered"])}, outcome ${String(last?.["outcome"])}: the retry loop waits for a writer outside the lease (the shape of candidate 2), as designed`);

    // (b) a begin that gives up (busyMs 300) replaces the connection (libsql). After A commits, does a begin succeed at once?
    const holderA2 = await unitOf(a, "probe.a2");
    await write(holderA2, ++id);
    const failing = await unitOf(quick, "probe.quick");
    const gaveUp = await write(failing, ++id).then(() => false, () => true);
    await holderA2.commit();
    const timed = async (storage: MikroStorage, label: string): Promise<number> => {
      const unit = await unitOf(storage, label);
      const startedAt = performance.now();
      await write(unit, ++id);
      await unit.commit();
      return Math.round(performance.now() - startedAt);
    };
    const again = await timed(quick, "probe.quick2");
    const third = await timed(c, "probe.c");
    const orphan = Math.max(again, third) > SLOW_MS;
    console.log(`[${driver}] (b) begin gave up: ${String(gaveUp)}; after A committed the same storage begins in ${again} ms, a third connection in ${third} ms: ` +
      `${orphan ? "MATCHES candidate 1 (an orphaned connection keeps the lock)" : "excludes candidate 1 (no orphaned lock after recovery)"}`);

    // (c) checkpoint(TRUNCATE) on another connection while B begins repeatedly, over a WAL grown by many rows.
    const bulk = await unitOf(a, "probe.bulk");
    await bulk.use(async (em) => {
      for (let n = 0; n < 40; n += 1) await em.execute(`insert into probe_t (id, v) select ${100_000 + n * 1000} + value, hex(randomblob(2000)) from (with recursive s(value) as (select 1 union all select value + 1 from s where value < 500) select value from s)`);
    });
    await bulk.commit();
    let slowestCheckpoint = 0;
    let slowestBegin = 0;
    for (let round = 0; round < 10; round += 1) {
      const cpStarted = performance.now();
      const cp = c.mikro.em.getConnection().execute("PRAGMA wal_checkpoint(TRUNCATE)");
      const beginStarted = performance.now();
      const unit = await unitOf(b, "probe.b2");
      await write(unit, ++id);
      await unit.commit();
      slowestBegin = Math.max(slowestBegin, Math.round(performance.now() - beginStarted));
      await cp;
      slowestCheckpoint = Math.max(slowestCheckpoint, Math.round(performance.now() - cpStarted));
    }
    console.log(`[${driver}] (c) wal_checkpoint(TRUNCATE) on another connection: slowest checkpoint ${slowestCheckpoint} ms, slowest begin ${slowestBegin} ms: ` +
      `${slowestBegin > SLOW_MS ? "MATCHES candidate 3 (a checkpoint stalls a begin)" : "excludes candidate 3 in process (no begin stall above 200 ms)"}`);
  } finally {
    for (const storage of [quick, c, b, a]) await storage.close().catch(() => undefined);
  }
}

try {
  for (const driver of ["libsql", "sqlite"]) await step(`scenarios ${driver}`, () => scenarios(driver));
  console.log("done");
} catch (error) {
  console.log(`failed: ${String(error)}`);
  process.exitCode = 1;
} finally {
  resetHostLogForTests();
  try { rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* the temp dir is left for the OS */ }
}
