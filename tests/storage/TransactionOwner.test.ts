import { expect, test } from "bun:test";
import { ConnectionTransactions, MikroUnit } from "@agent-harness/storage/orm/mikro/Unit";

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

test("an uncertain rollback refuses queued owners instead of reusing the physical transaction", async () => {
  const connection = new ConnectionTransactions();
  const first = new MikroUnit(manager("rollback").em, undefined, "sqlite", null, null, connection);
  await first.use(async () => undefined);
  const otherManager = manager();
  const other = new MikroUnit(otherManager.em, undefined, "sqlite", null, null, connection);
  const queued = other.use(async () => undefined).then(() => null, error => error);
  await expect(first.rollback()).rejects.toThrow("fixture rollback");
  expect((await queued).message).toBe("fixture rollback");
  expect(otherManager.calls).toEqual([]);
});

test("an aborted queued event-log read never starts later and leaves the next owner usable", async () => {
  const connection = new ConnectionTransactions();
  const writer = new MikroUnit(manager().em, undefined, "sqlite", null, null, connection);
  const readerManager = manager();
  const reader = new MikroUnit(readerManager.em, undefined, "sqlite", null, null, connection);
  await writer.use(async () => undefined);
  const stop = new AbortController();
  let read = false;
  const queued = reader.withSettledEventLog(async () => { read = true; }, stop.signal);
  await Bun.sleep(0);
  stop.abort(new Error("fixture cancel"));
  await expect(queued).rejects.toThrow("fixture cancel");
  await writer.rollback();
  await reader.withSettledEventLog(async () => undefined);
  expect(read).toBe(false);
  expect(readerManager.calls).toEqual(["begin", "commit"]);
});
