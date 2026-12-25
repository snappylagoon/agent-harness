import { expect, test } from "bun:test";
import { ConnectionTransactions, MikroUnit, runDetached } from "@agent-harness/storage/orm/mikro/Unit";

function manager(failure: "begin" | "commit" | "rollback" | null = null) {
  let fail = failure;
  const calls: string[] = [];
  const operation = async (name: string): Promise<void> => {
    calls.push(name);
    if (fail === name) { fail = null; throw new Error(`fixture ${name}`); }
  };
  return {
    calls,
    em: { begin: () => operation("begin"), commit: () => operation("commit"), rollback: () => operation("rollback"), clear() {} } as unknown as ConstructorParameters<typeof MikroUnit>[0],
  };
}

test.each(["begin", "commit"] as const)("a failed %s permits rollback, retry and the next transaction owner", async (failure) => {
  const connection = new ConnectionTransactions();
  const first = manager(failure);
  const unit = new MikroUnit(first.em, undefined, "sqlite", null, null, connection);
  if (failure === "begin") await expect(unit.use(async () => undefined)).rejects.toThrow("fixture begin");
  else {
    await unit.use(async () => undefined);
    await expect(unit.commit()).rejects.toThrow("fixture commit");
  }
  await unit.rollback();
  const next = new MikroUnit(manager().em, undefined, "sqlite", null, null, connection);
  await next.use(async () => undefined);
  await next.commit();
  await unit.use(async () => undefined);
  await unit.commit();
  expect(unit.open).toBe(false);
});

test.each(["explicit", "busy"] as const)("an uncertain %s rollback refuses queued statements and committed-log readers", async path => {
  const connection = new ConnectionTransactions();
  const first = new MikroUnit(manager("rollback").em, undefined, "sqlite", null, null, connection);
  await first.use(async () => undefined);
  const otherManager = manager();
  const other = new MikroUnit(otherManager.em, undefined, "sqlite", null, null, connection);
  const readerManager = manager();
  const reader = new MikroUnit(readerManager.em, undefined, "sqlite", null, null, connection);
  // Other requests: they run in their own flow, so they wait for the lease of `first` without being nested in it.
  const queued = runDetached(() => other.use(async () => undefined)).then(() => null, error => error);
  const subscription = runDetached(() => reader.withSettledEventLog(async () => undefined)).then(() => null, error => error);
  const rollback = path === "explicit" ? first.rollback() : first.use(async () => {
    throw Object.assign(new Error("fixture busy"), { code: "SQLITE_BUSY" });
  });
  await expect(rollback).rejects.toThrow("fixture rollback");
  expect((await queued).message).toBe("fixture rollback");
  expect((await subscription).message).toBe("fixture rollback");
  expect(otherManager.calls).toEqual([]);
  expect(readerManager.calls).toEqual([]);
});

test("an aborted queued event-log read never starts later and leaves the next owner usable", async () => {
  const connection = new ConnectionTransactions();
  const writer = new MikroUnit(manager().em, undefined, "sqlite", null, null, connection);
  const readerManager = manager();
  const reader = new MikroUnit(readerManager.em, undefined, "sqlite", null, null, connection);
  await writer.use(async () => undefined);
  const stop = new AbortController();
  let read = false;
  const queued = runDetached(() => reader.withSettledEventLog(async () => { read = true; }, stop.signal));
  await Bun.sleep(0);
  stop.abort(new Error("fixture cancel"));
  await expect(queued).rejects.toThrow("fixture cancel");
  await writer.rollback();
  await reader.withSettledEventLog(async () => undefined);
  expect(read).toBe(false);
  expect(readerManager.calls).toEqual(["begin", "commit"]);
});
