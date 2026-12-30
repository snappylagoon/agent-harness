import { expect, mock, test } from "bun:test";
import type { SqlEntityManager } from "@mikro-orm/sql";
import { TransactionOwnership } from "@agent-harness/sessions";
import { ManualClock } from "@agent-harness/core/Clock";
import { MikroUnit } from "../src/orm/mikro/Unit";
import { MikroSessionUnitOfWork } from "../src/orm/mikro/UnitOfWork";
import { savepoint } from "../src/orm/mikro/repositories/Support";

function manager(execute: (sql: string) => Promise<unknown>, rollbackFails = false) {
  return {
    begin: mock(async () => {}), commit: mock(async () => {}), clear: mock(() => {}),
    execute: mock(execute),
    rollback: mock(async () => { if (rollbackFails) throw Error("driver rollback failure"); }),
  };
}

for (const rollbackFails of [false, true]) {
  test(`busy abandonment preserves the original error without reopening a transaction (rollback failure: ${rollbackFails})`, async () => {
    const busy = Object.assign(Error("busy mutation"), { code: "SQLITE_BUSY" });
    const statements: string[] = [];
    const em = manager(async sql => {
      statements.push(sql);
      if (sql === "mutation") throw busy;
      return [];
    }, rollbackFails);
    const unit = new MikroUnit(em as unknown as SqlEntityManager);
    let wakes = 0;
    await expect(savepoint(unit, async () => {
      unit.afterCommit(() => { wakes++; });
      await unit.use(async tx => { await tx.execute("mutation"); });
    })).rejects.toBe(busy);
    expect(em.begin).toHaveBeenCalledTimes(1);
    expect(em.rollback).toHaveBeenCalledTimes(1);
    expect(statements).toHaveLength(2);
    expect(statements[0]).toMatch(/^savepoint /);
    expect(statements[1]).toBe("mutation");
    expect(unit.open).toBe(false);
    await unit.commit();
    expect(wakes).toBe(0);
  });
}

test("failed savepoint cleanup abandons the unit without masking the primary error", async () => {
  const primary = Error("application failure");
  const em = manager(async sql => {
    if (sql.startsWith("rollback to ")) throw Error("savepoint disappeared");
    return [];
  });
  const unit = new MikroUnit(em as unknown as SqlEntityManager);
  await expect(savepoint(unit, async () => { throw primary; })).rejects.toBe(primary);
  expect(em.begin).toHaveBeenCalledTimes(1);
  expect(em.rollback).toHaveBeenCalledTimes(1);
  expect(unit.open).toBe(false);
});

test("ordinary savepoint failure keeps the outer transaction open after rollback and release", async () => {
  const primary = Error("command refused");
  const statements: string[] = [];
  const em = manager(async sql => { statements.push(sql); return []; });
  const unit = new MikroUnit(em as unknown as SqlEntityManager);
  try {
    await expect(savepoint(unit, async () => { throw primary; })).rejects.toBe(primary);
    expect(statements).toHaveLength(3);
    expect(statements[1]).toMatch(/^rollback to /);
    expect(statements[2]).toMatch(/^release /);
    expect(unit.open).toBe(true);
    expect(em.rollback).not.toHaveBeenCalled();
  } finally { await unit.rollback(); }
});

test("autocommit units do not advertise transactional after-commit support", () => {
  const unit = new MikroUnit({} as SqlEntityManager, new ManualClock(), "sqlite", null, null, null, "autocommit");
  expect(new MikroSessionUnitOfWork(unit).transactionCapabilities()).toEqual({ ownership: TransactionOwnership.Owned, afterCommit: false });
});
