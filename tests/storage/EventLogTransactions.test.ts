import { expect, test } from "bun:test";
import { MikroUnit } from "@agent-harness/storage/orm/mikro/Unit";
type Manager = ConstructorParameters<typeof MikroUnit>[0];

function world() {
  const calls: string[] = [];
  let failCommit = false;
  const manager = {
    begin: async () => { calls.push("begin"); },
    commit: async () => { calls.push("commit"); if (failCommit) throw new Error("commit failed"); },
    rollback: async () => { calls.push("rollback"); },
    clear: () => undefined,
  };
  const unit = new MikroUnit(manager as unknown as Manager);
  return { unit, calls, failCommit: (value: boolean) => { failCommit = value; } };
}

test.each(["commit", "rollback", "busy abandon"])("event-log waiter releases on %s without holding the writer queue", async (action) => {
  const { unit } = world();
  await unit.use(async () => undefined);
  let ran = false;
  const read = unit.withSettledEventLog(async operation => operation.use(async () => { ran = true; return 7; }));
  await Bun.sleep(5);
  expect(ran).toBe(false);
  if (action === "commit") await unit.commit();
  if (action === "rollback") await unit.rollback();
  if (action === "busy abandon") {
    await expect(unit.use(async () => { throw Object.assign(new Error("busy"), { code: "SQLITE_BUSY" }); })).rejects.toThrow("busy");
  }
  expect(await read).toBe(7);
  expect(unit.open).toBe(false);
});

test("writer cannot interleave between a committed log check and its read", async () => {
  const { unit, calls } = world();
  let release!: () => void;
  let entered!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const read = unit.withSettledEventLog(async operation => {
    await operation.use(async () => { calls.push("read head"); });
    entered();
    await gate;
    await operation.use(async () => { calls.push("read rows"); });
  });
  await ready;
  const writer = unit.use(async () => { calls.push("writer"); });
  await Bun.sleep(5);
  expect(calls).toEqual(["begin", "read head"]);
  release();
  await read;
  await writer;
  expect(calls).toEqual(["begin", "read head", "read rows", "commit", "begin", "writer"]);
  await unit.rollback();
});

test("failed commit keeps readers waiting until rollback and never runs after-commit hooks", async () => {
  const { unit, failCommit } = world();
  await unit.use(async () => undefined);
  let emitted = 0;
  let read = false;
  unit.afterCommit(() => { emitted++; });
  const pending = unit.withSettledEventLog(async () => { read = true; });
  await Bun.sleep(5);
  failCommit(true);
  await expect(unit.commit()).rejects.toThrow("commit failed");
  expect([unit.open, read, emitted]).toEqual([true, false, 0]);
  failCommit(false);
  await unit.rollback();
  await pending;
  expect([read, emitted]).toEqual([true, 0]);
});

test("aborting a settlement wait removes its abort listener and leaves writer ownership intact", async () => {
  const { unit } = world();
  await unit.use(async () => undefined);
  const stop = new AbortController();
  let removed = 0;
  const remove = stop.signal.removeEventListener.bind(stop.signal);
  stop.signal.removeEventListener = (...args: Parameters<typeof remove>) => { removed++; remove(...args); };
  let ran = false;
  const pending = unit.withSettledEventLog(async () => { ran = true; }, stop.signal);
  const outcome = pending.then(() => null, (error: unknown) => error);
  await Bun.sleep(5);
  stop.abort(new Error("stopped"));
  expect(await outcome).toBeInstanceOf(Error);
  expect([removed, ran, unit.open]).toEqual([1, false, true]);
  await unit.rollback();
  await unit.withSettledEventLog(async () => undefined);
  expect(ran).toBe(false);
});

test("a failed event-log operation rolls back only its own transaction", async () => {
  const { unit, calls } = world();
  await expect(unit.withSettledEventLog(operation => operation.use(async () => { throw new Error("read failed"); }))).rejects.toThrow("read failed");
  expect(calls).toEqual(["begin", "rollback"]);
  await unit.use(async () => { calls.push("next writer"); });
  expect(unit.open).toBe(true);
  await unit.rollback();
});

test("an operation that replaces a lost PostgreSQL manager leaves the next operation on that manager", async () => {
  const replacement = { begin: async () => undefined, commit: async () => undefined, rollback: async () => undefined, clear: () => undefined };
  const manager = { ...replacement, execute: async () => [], rollback: async () => { throw new Error("connection lost"); } };
  const unit = new MikroUnit(manager as unknown as Manager, undefined, "postgres", null, () => replacement as unknown as Manager);
  await expect(unit.withSettledEventLog(operation => operation.use(async () => { throw new Error("read failed"); }))).rejects.toThrow("read failed");
  await unit.use(async em => { expect(em).toBe(replacement as unknown as Manager); });
  await unit.commit();
});
