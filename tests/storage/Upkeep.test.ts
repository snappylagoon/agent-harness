import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { resetHostLogForTests } from "@agent-harness/core/HostLog";
import { SQLITE_MMAP_SIZE_BYTES } from "@agent-harness/storage/orm/mikro/Begin";
import type { MikroStorage } from "@agent-harness/storage/orm/mikro/Storage";
import type { MikroSessionUnitOfWork } from "@agent-harness/storage/orm/mikro/UnitOfWork";
import { ConnectionTransactions } from "@agent-harness/storage/orm/mikro/Unit";
import { UpkeepAction, UpkeepConstants, UpkeepPhase, UpkeepScheduler, decideUpkeep } from "@agent-harness/storage/orm/mikro/Upkeep";
import type { UpkeepInput, UpkeepTimers } from "@agent-harness/storage/orm/mikro/Upkeep";
import { openStorage } from "@agent-harness/storage/Storage";

const dirs: string[] = [];
afterEach(() => {
  resetHostLogForTests();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const quiet: UpkeepInput = {
  phase: UpkeepPhase.Idle,
  leaseHeld: false,
  waiters: 0,
  readerSnapshotActive: false,
  msSinceLastWrite: 0,
  writesSinceCheckpoint: 0,
  msSinceOptimize: 1000,
};

describe("decideUpkeep", () => {
  test.each([
    { when: "a unit holds the lease", input: { leaseHeld: true, msSinceOptimize: null }, action: UpkeepAction.None },
    { when: "a unit waits for the lease", input: { waiters: 1, msSinceOptimize: null }, action: UpkeepAction.None },
    { when: "the scheduler is stopped", input: { phase: UpkeepPhase.Stopped, msSinceOptimize: null }, action: UpkeepAction.None },
    { when: "an action runs", input: { phase: UpkeepPhase.Running, msSinceOptimize: null }, action: UpkeepAction.None },
    { when: "nothing was optimized yet", input: { msSinceOptimize: null }, action: UpkeepAction.Optimize },
    { when: "the optimize is old", input: { msSinceOptimize: UpkeepConstants.OptimizeEveryMs }, action: UpkeepAction.Optimize },
    { when: "a burst just ended but the writer is not quiet", input: { writesSinceCheckpoint: UpkeepConstants.BurstWrites, msSinceLastWrite: 10 }, action: UpkeepAction.None },
    { when: "a burst ended and the writer is quiet", input: { writesSinceCheckpoint: UpkeepConstants.BurstWrites, msSinceLastWrite: UpkeepConstants.PassiveQuietMs }, action: UpkeepAction.CheckpointPassive },
    { when: "few writes and a short quiet", input: { writesSinceCheckpoint: 3, msSinceLastWrite: UpkeepConstants.PassiveQuietMs }, action: UpkeepAction.None },
    { when: "idle for a long time", input: { writesSinceCheckpoint: 3, msSinceLastWrite: UpkeepConstants.TruncateQuietMs }, action: UpkeepAction.CheckpointTruncate },
    { when: "idle for a long time with a reader snapshot", input: { writesSinceCheckpoint: 3, msSinceLastWrite: UpkeepConstants.TruncateQuietMs, readerSnapshotActive: true }, action: UpkeepAction.None },
    { when: "idle for a long time after a burst with a reader snapshot", input: { writesSinceCheckpoint: UpkeepConstants.BurstWrites, msSinceLastWrite: UpkeepConstants.TruncateQuietMs, readerSnapshotActive: true }, action: UpkeepAction.CheckpointPassive },
    { when: "idle for a long time and the WAL is empty", input: { writesSinceCheckpoint: 3, msSinceLastWrite: UpkeepConstants.TruncateQuietMs, walPages: 0 }, action: UpkeepAction.None },
  ])("$when: $action", ({ input, action }) => {
    expect(decideUpkeep({ ...quiet, ...input })).toBe(action);
  });
});

function fakeTimers() {
  let now = 0;
  let tick: (() => void) | undefined;
  const timers: UpkeepTimers = {
    now: () => now,
    setInterval: (run) => { tick = run; return "handle"; },
    clearInterval: () => { tick = undefined; },
  };
  return { timers, advance: (ms: number) => { now += ms; }, fire: () => tick?.(), armed: () => tick !== undefined };
}

describe("UpkeepScheduler", () => {
  test("never runs inside a lease, runs once the lease is free", async () => {
    const clock = fakeTimers();
    const writer = new ConnectionTransactions();
    const ran: string[] = [];
    const scheduler = new UpkeepScheduler({
      writer, reader: new ConnectionTransactions(), timers: clock.timers,
      run: async (action) => { ran.push(`${action}:${writer.current?.label}`); return {}; },
    });
    const release = await writer.acquire(undefined, "turn.execute");
    clock.advance(UpkeepConstants.TickMs);
    expect(await scheduler.tick()).toBe(UpkeepAction.None);
    expect(ran).toEqual([]);
    release();
    await Promise.resolve();
    clock.advance(UpkeepConstants.TickMs);
    expect(await scheduler.tick()).toBe(UpkeepAction.Optimize);
    expect(ran).toEqual(["optimize:upkeep"]);
    expect(writer.current).toBeNull();
    expect(scheduler.phase).toBe(UpkeepPhase.Idle);
  });

  test("does nothing while another unit holds the lease, and nothing runs after it", async () => {
    const clock = fakeTimers();
    const writer = new ConnectionTransactions();
    const ran: string[] = [];
    const scheduler = new UpkeepScheduler({
      writer, reader: new ConnectionTransactions(), timers: clock.timers,
      run: async (action) => { ran.push(action); return {}; },
    });
    const release = await writer.acquire(undefined, "other");
    const pending = scheduler.tick();
    expect(await pending).toBe(UpkeepAction.None);
    release();
    expect(ran).toEqual([]);
  });

  test("stop cancels the timer and later ticks do nothing", async () => {
    const clock = fakeTimers();
    const ran: string[] = [];
    const scheduler = new UpkeepScheduler({
      writer: new ConnectionTransactions(), reader: new ConnectionTransactions(), timers: clock.timers,
      run: async (action) => { ran.push(action); return {}; },
    });
    scheduler.start();
    expect(clock.armed()).toBe(true);
    await scheduler.stop();
    expect(clock.armed()).toBe(false);
    expect(await scheduler.tick()).toBe(UpkeepAction.None);
    expect(ran).toEqual([]);
  });
});

describe("a file database", () => {
  test("checkpoints with busy 0 and has the mmap pragma on writer and reader", async () => {
    const dir = mkdtempSync(join(tmpdir(), "upkeep-"));
    dirs.push(dir);
    const storage = (await openStorage(`sqlite:${join(dir, "u.db").replaceAll("\\", "/")}`)) as MikroStorage;
    try {
      await storage.createSchema();
      const unit = (await storage.unitOfWork("upkeep.test")) as MikroSessionUnitOfWork;
      for (let n = 1; n <= 30; n += 1) {
        await unit.eventLog.append({ id: `e${n}`, type: "session.updated", source: "host", subject: "s", time: new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString(), data: {} });
      }
      await unit.commit();
      const internals = storage as unknown as {
        runUpkeep(action: string): Promise<Record<string, unknown>>;
        hooks: { reader: MikroStorage["mikro"] };
      };
      const result = await internals.runUpkeep(UpkeepAction.CheckpointTruncate);
      expect(Number(result.busy)).toBe(0);
      const mmap = async (orm: MikroStorage["mikro"]): Promise<number> =>
        Number(Object.values((await orm.em.getConnection().execute<Record<string, unknown>[]>("PRAGMA mmap_size"))[0] ?? {})[0]);
      expect([await mmap(storage.mikro), await mmap(internals.hooks.reader)]).toEqual([SQLITE_MMAP_SIZE_BYTES, SQLITE_MMAP_SIZE_BYTES]);
    } finally {
      await storage.close();
    }
  });
});
