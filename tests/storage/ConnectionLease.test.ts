import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HostLogKind, configureHostLog, flushHostLog, resetHostLogForTests } from "@agent-harness/core/HostLog";
import { ConnectionTransactions, LeaseTimeoutError, MikroUnit, NestedLeaseError, runDetached } from "@agent-harness/storage/orm/mikro/Unit";
import { WAL_AUTOCHECKPOINT_PAGES, WAL_JOURNAL_SIZE_LIMIT_BYTES } from "@agent-harness/storage/orm/mikro/Begin";
import type { MikroStorage } from "@agent-harness/storage/orm/mikro/Storage";
import { MikroSessionUnitOfWork } from "@agent-harness/storage/orm/mikro/UnitOfWork";
import { openStorage } from "@agent-harness/storage/Storage";

const dirs: string[] = [];
const fresh = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "lease-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  resetHostLogForTests();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fake() {
  const calls: string[] = [];
  return {
    calls,
    em: { begin: async () => { calls.push("begin"); }, commit: async () => { calls.push("commit"); }, rollback: async () => { calls.push("rollback"); }, clear() {} } as unknown as ConstructorParameters<typeof MikroUnit>[0],
  };
}

const unitOn = (connection: ConnectionTransactions, label: string): MikroUnit => {
  const unit = new MikroUnit(fake().em, undefined, "sqlite", null, null, connection);
  unit.label = label;
  return unit;
};

const logged = (dir: string): Record<string, unknown>[] => {
  flushHostLog();
  return readFileSync(join(dir, "host.log"), "utf8").trim().split("\n").map((text) => JSON.parse(text) as Record<string, unknown>);
};

describe("the nested lease detector", () => {
  const noop = async (): Promise<void> => undefined;
  // Each flow runs in its own async context, as a request or a task does.
  const flow = <T>(work: () => Promise<T>): Promise<T> => runDetached(work);
  const nestedIn = async (connection: ConnectionTransactions, end: "open" | "commit" | "rollback"): Promise<void> => {
    const outer = unitOn(connection, "outer.turn");
    try {
      await outer.use(noop);
      if (end === "commit") await outer.commit();
      if (end === "rollback") await outer.rollback();
      await unitOn(connection, "inner.probe").use(noop);
    } finally {
      await outer.commit();
    }
  };

  test("a unit opened while the same flow holds the lease fails at once in strict mode, naming both labels", async () => {
    const started = performance.now();
    const error = await flow(() => nestedIn(new ConnectionTransactions({ strict: true }), "open")).then(() => null, (caught: unknown) => caught);
    expect(error).toBeInstanceOf(NestedLeaseError);
    expect(error).toMatchObject({ holder: "outer.turn", waiter: "inner.probe", code: "nested_lease" });
    expect((error as Error).message).toContain('"outer.turn"');
    expect((error as Error).message).toContain('"inner.probe"');
    expect(performance.now() - started).toBeLessThan(500);
  });

  test.each([
    { end: "commit" as const },
    { end: "rollback" as const },
  ])("a unit opened after the flow's own $end passes", async ({ end }) => {
    await flow(() => nestedIn(new ConnectionTransactions({ strict: true }), end));
  });

  test("two requests in separate contexts wait for each other without an error", async () => {
    const connection = new ConnectionTransactions({ strict: true });
    const request = async (label: string): Promise<void> => {
      const unit = unitOn(connection, label);
      await unit.use(noop);
      await Bun.sleep(15);
      await unit.commit();
    };
    await Promise.all([flow(() => request("request.a")), flow(() => request("request.b"))]);
    expect(connection.acquisitions).toBe(2);
  });

  test("work wrapped in runDetached waits for the unit to end without an error", async () => {
    const connection = new ConnectionTransactions({ strict: true });
    const outer = unitOn(connection, "outer.turn");
    await flow(async () => {
      await outer.use(noop);
      const waiting = runDetached(() => unitOn(connection, "detached.task").use(noop));
      await Bun.sleep(20);
      await outer.commit();
      await waiting;
    });
  });

  test("normal mode logs nested_lease at once and fails after the grace; the lease stays usable", async () => {
    const dir = fresh();
    configureHostLog({ dir, flushMs: 1 });
    const connection = new ConnectionTransactions({ strict: false, nestedGraceMs: 60 });
    const started = performance.now();
    const error = await flow(() => nestedIn(connection, "open")).then(() => null, (caught: unknown) => caught);
    expect(error).toBeInstanceOf(NestedLeaseError);
    expect(performance.now() - started).toBeGreaterThanOrEqual(50);
    const line = logged(dir).find((one) => one["kind"] === HostLogKind.NestedLease);
    expect(line).toMatchObject({ level: "warn", holder: "outer.turn", waiter: "inner.probe" });
    expect(typeof line?.["stack"]).toBe("string");
    await flow(async () => { const next = unitOn(connection, "next"); await next.use(noop); await next.commit(); });
  });

  test("normal mode lets the nested request through when the holder ends within the grace", async () => {
    const connection = new ConnectionTransactions({ strict: false, nestedGraceMs: 500 });
    const outer = unitOn(connection, "outer.turn");
    await flow(async () => {
      await outer.use(noop);
      const waiting = unitOn(connection, "inner.late").use(noop);
      await Bun.sleep(20);
      await outer.commit();
      await waiting;
    });
  });
});

describe("the connection lease, timeouts and logs", () => {
  test("a wait that runs out fails with a typed error naming the holder and its hold time, and never takes the lease later", async () => {
    const connection = new ConnectionTransactions({ timeoutMs: 40 });
    const holder = unitOn(connection, "slow.holder");
    await holder.use(async () => undefined);
    await Bun.sleep(20);
    const waiterManager = fake();
    const waiter = new MikroUnit(waiterManager.em, undefined, "sqlite", null, null, connection);
    waiter.label = "late.waiter";
    const error = await runDetached(() => waiter.use(async () => undefined)).then(() => null, (caught: unknown) => caught);
    expect(error).toBeInstanceOf(LeaseTimeoutError);
    const timeout = error as LeaseTimeoutError;
    expect(timeout.holder).toBe("slow.holder");
    expect(timeout.heldMs).toBeGreaterThanOrEqual(40);
    expect(timeout.message).toContain('held by "slow.holder"');
    await holder.commit();
    await Bun.sleep(5);
    expect(waiterManager.calls).toEqual([]);
    const next = unitOn(connection, "next");
    await next.use(async () => undefined);
    await next.commit();
  });

  test("a settlement wait that runs out fails with the same typed error", async () => {
    const connection = new ConnectionTransactions({ timeoutMs: 30 });
    const writer = unitOn(connection, "writer");
    await writer.use(async () => undefined);
    const reader = unitOn(connection, "reader");
    const error = await runDetached(() => reader.withSettledEventLog(async () => undefined)).then(() => null, (caught: unknown) => caught);
    expect(error).toBeInstanceOf(LeaseTimeoutError);
    expect((error as LeaseTimeoutError).holder).toBe("writer");
    await writer.rollback();
  });

  test("the host log records a lease wait, a held lease (watchdog and release) and a slow transaction with the unit label", async () => {
    const dir = fresh();
    configureHostLog({ dir, flushMs: 1 });
    const connection = new ConnectionTransactions({ timeoutMs: 0, heldWarnMs: 30 });
    const holder = unitOn(connection, "log.holder");
    await holder.use(async () => undefined);
    const waiter = unitOn(connection, "log.waiter");
    const waiting = runDetached(() => waiter.use(async () => undefined));
    await Bun.sleep(260);
    await holder.commit();
    await waiting;
    await waiter.commit();
    const lines = logged(dir);
    expect(lines.some((line) => line["kind"] === HostLogKind.LeaseHeld && line["phase"] === "still_held" && line["label"] === "log.holder")).toBe(true);
    expect(lines.some((line) => line["kind"] === HostLogKind.LeaseHeld && line["phase"] === "released" && line["label"] === "log.holder")).toBe(true);
    expect(lines.some((line) => line["kind"] === HostLogKind.SlowTransaction && line["label"] === "log.holder" && line["statements"] === 1)).toBe(true);
  });

  test("a released lease line splits the hold into statement time and awaiting time", async () => {
    const dir = fresh();
    configureHostLog({ dir, flushMs: 1 });
    const connection = new ConnectionTransactions({ timeoutMs: 0, heldWarnMs: 1 });
    const unit = unitOn(connection, "split.holder");
    await unit.use(async () => { await Bun.sleep(30); });
    await Bun.sleep(80);
    await unit.commit();
    const line = logged(dir).find((one) => one["kind"] === HostLogKind.LeaseHeld && one["phase"] === "released" && one["label"] === "split.holder");
    const { sqlMs, awaitMs, heldMs } = line as { sqlMs: number; awaitMs: number; heldMs: number };
    expect(typeof sqlMs).toBe("number");
    expect(typeof awaitMs).toBe("number");
    expect(sqlMs).toBeGreaterThanOrEqual(20);
    expect(awaitMs).toBeGreaterThanOrEqual(60);
    expect(Math.abs(sqlMs + awaitMs - heldMs)).toBeLessThanOrEqual(2);
  });

  test("a lease wait above the threshold is logged with the holder", async () => {
    const dir = fresh();
    configureHostLog({ dir, flushMs: 1 });
    const connection = new ConnectionTransactions({ timeoutMs: 0 });
    const holder = unitOn(connection, "w.holder");
    await holder.use(async () => undefined);
    const waiting = runDetached(() => unitOn(connection, "w.waiter").use(async () => undefined));
    await Bun.sleep(560);
    await holder.commit();
    await waiting;
    const line = logged(dir).find((one) => one["kind"] === HostLogKind.LeaseWait);
    expect(line).toMatchObject({ label: "w.waiter", holder: "w.holder", outcome: "granted" });
  });
});

describe("a file store", () => {
  test("sets WAL durability and size pragmas on its connection", async () => {
    const dir = fresh();
    const storage = (await openStorage(`sqlite:${join(dir, "p.db").replaceAll("\\", "/")}`)) as MikroStorage;
    try {
      const connection = storage.mikro.em.getConnection();
      const value = async (name: string): Promise<number> => Number(Object.values((await connection.execute<Record<string, unknown>[]>(`PRAGMA ${name}`))[0] ?? {})[0]);
      expect(await value("synchronous")).toBe(1);
      expect(await value("journal_size_limit")).toBe(WAL_JOURNAL_SIZE_LIMIT_BYTES);
      expect(await value("wal_autocheckpoint")).toBe(WAL_AUTOCHECKPOINT_PAGES);
    } finally {
      await storage.close();
    }
  });

  test("trim in batches removes the oldest rows first and all of them over several calls", async () => {
    const dir = fresh();
    const storage = (await openStorage(`sqlite:${join(dir, "t.db").replaceAll("\\", "/")}`)) as MikroStorage;
    try {
      await storage.createSchema();
      const log = await storage.eventLog();
      for (let n = 1; n <= 7; n += 1) {
        await log.append({ id: `e${n}`, type: "session.updated", source: "host", subject: "s", time: new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString(), data: {} });
      }
      const cutoff = new Date(Date.UTC(2026, 0, 1, 0, 1, 0));
      expect([await log.trimByAge(cutoff, 3), await log.floor()]).toEqual([3, 4]);
      expect([await log.trimByAge(cutoff, 3), await log.floor()]).toEqual([3, 7]);
      expect([await log.trimByAge(cutoff, 3), await log.trimByAge(cutoff, 3)]).toEqual([1, 0]);
    } finally {
      await storage.close();
    }
  });
});

describe("a lease timeout is not a lost connection", () => {
  const timeout = (): LeaseTimeoutError => new LeaseTimeoutError("waiter", 5000, "holder", 4000);
  const nested = (): NestedLeaseError => new NestedLeaseError("holder", "waiter");
  // The owner methods use no state: a null this is enough.
  const owner = MikroSessionUnitOfWork.prototype;
  const ask = (error: unknown): { lease: boolean; lost: boolean } => ({
    lease: owner.leaseTimeout.call(null, error),
    lost: owner.lostConnection.call({ leaseTimeout: owner.leaseTimeout }, error),
  });

  test.each([
    ["a lease timeout", timeout(), { lease: true, lost: false }],
    ["a lease timeout as the cause of another error", new Error("outer", { cause: timeout() }), { lease: true, lost: false }],
    ["a lease timeout whose text looks like a lost connection", Object.assign(timeout(), { message: "database connection closed" }), { lease: true, lost: false }],
    ["a nested lease request", nested(), { lease: true, lost: false }],
    ["a nested lease request as the cause of another error", new Error("outer", { cause: nested() }), { lease: true, lost: false }],
    ["a closed database", new Error("use a closed database"), { lease: false, lost: true }],
    ["an ordinary error", new Error("boom"), { lease: false, lost: false }],
    ["a value that is not an error", "database connection closed", { lease: false, lost: false }],
  ])("%s", (_name, error, expected) => {
    expect(ask(error)).toEqual(expected);
  });
});
