import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "bun:test";

import { ManualClock } from "@agent-harness/core/Clock";
import type { IEventLog } from "@agent-harness/storage/EventLog";
import type { MikroStorage } from "@agent-harness/storage/orm/mikro/Storage";
import { databaseOf, DEFAULT_URL, openStorage } from "@agent-harness/storage/Storage";
import { ON_SERVER, START } from "../db/support";

const dir = mkdtempSync(join(tmpdir(), "agh-events-"));
afterAll(() => {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // a temp folder: left for the OS
  }
});

const STORAGE_URL = process.env["STORAGE_URL"] ?? "";
const SCHEME = databaseOf(STORAGE_URL === "" ? DEFAULT_URL : STORAGE_URL) === "sqlite" ? "sqlite" : "libsql";
let counter = 0;

async function open(): Promise<{ log: IEventLog; clock: ManualClock; storage: MikroStorage }> {
  const clock = new ManualClock(START);
  counter += 1;
  const url = ON_SERVER ? STORAGE_URL : `${SCHEME}:${join(dir, `e${counter}.db`).replaceAll("\\", "/")}`;
  const storage = (await openStorage(url, { clock, ...(ON_SERVER ? { schema: `t_ev_${process.pid}_${counter}` } : {}) })) as MikroStorage;
  await storage.createSchema();
  return { log: await storage.eventLog(), clock, storage };
}

const draft = (n: number, at = START) => ({
  id: `e${n}`,
  type: n % 2 === 0 ? "session.updated" : "session.created",
  source: "host",
  subject: `s${n}`,
  time: at.toISOString(),
  data: { n },
});

async function fill(log: IEventLog, count: number): Promise<void> {
  for (let n = 1; n <= count; n += 1) {
    await log.append(draft(n, new Date(START.getTime() + n * 1000)));
  }
}

describe("the event log", () => {
  test("append then read in seq order, and head", async () => {
    const { log, storage } = await open();
    expect(await log.head()).toBe(0);
    expect(await log.floor()).toBe(1);
    await fill(log, 3);
    const stored = await log.read(0, 10);
    expect(stored.map((event) => event.seq)).toEqual([1, 2, 3]);
    expect(stored[1]).toEqual({ seq: 2, ...draft(2, new Date(START.getTime() + 2000)) });
    expect((await log.read(1, 1)).map((event) => event.id)).toEqual(["e2"]);
    expect((await log.read(0, 10, ["session.updated"])).map((event) => event.id)).toEqual(["e2"]);
    expect(await log.head()).toBe(3);
    await storage.close();
  });

  test.each([
    ["by seq", async (log: IEventLog) => await log.trimBefore(3), 2, 3],
    ["by age", async (log: IEventLog) => await log.trimByAge(new Date(START.getTime() + 2500)), 2, 3],
    ["to a count", async (log: IEventLog) => await log.trimToCount(2), 3, 4],
  ])("trim %s moves the floor and keeps head", async (_name, trim, removed, floor) => {
    const { log, storage } = await open();
    await fill(log, 5);
    expect(await trim(log)).toBe(removed);
    expect(await log.floor()).toBe(floor);
    expect(await log.head()).toBe(5);
    await storage.close();
  });

  test("a trimmed-empty log keeps head and floor is head + 1", async () => {
    const { log, storage } = await open();
    await fill(log, 2);
    expect(await log.trimToCount(0)).toBe(2);
    expect(await log.head()).toBe(2);
    expect(await log.floor()).toBe(3);
    expect((await log.append(draft(9))).seq).toBe(3);
    await storage.close();
  });
});

describe("the consumer lease", () => {
  test.each([
    ["free", null, 0, true],
    ["held by me", "me", 5, true],
    ["held by another and live", "other", 5, false],
    ["held by another and expired", "other", 40, true],
  ])("%s", async (_name, holder, elapsed, wins) => {
    const { log, clock, storage } = await open();
    await log.createConsumer("c", 0);
    if (holder !== null) {
      expect(await log.tryAcquireLease("c", holder, 30_000)).toBe(true);
    }
    clock.advance(elapsed);
    expect(await log.tryAcquireLease("c", "me", 30_000)).toBe(wins);
    expect((await log.loadConsumer("c"))?.owner).toBe(wins ? "me" : holder);
    await storage.close();
  });

  test("a process that lost its lease cannot advance the offset or renew", async () => {
    const { log, clock, storage } = await open();
    await log.createConsumer("c", 0);
    await log.tryAcquireLease("c", "old", 30_000);
    expect(await log.advanceOffset("c", "old", 4)).toBe(true);
    clock.advance(31);
    expect(await log.tryAcquireLease("c", "new", 30_000)).toBe(true);
    expect(await log.advanceOffset("c", "old", 9)).toBe(false);
    expect(await log.renewLease("c", "old", 30_000)).toBe(false);
    expect((await log.loadConsumer("c"))?.lastSeq).toBe(4);
    expect(await log.releaseLease("c", "new")).toBe(true);
    expect((await log.loadConsumer("c"))?.owner).toBeNull();
    await storage.close();
  });

  test("createConsumer keeps an existing offset", async () => {
    const { log, storage } = await open();
    await log.createConsumer("c", 7);
    expect((await log.createConsumer("c", 0)).lastSeq).toBe(7);
    await storage.close();
  });
});

describe("dead letters", () => {
  test("round trip, by consumer", async () => {
    const { log, storage } = await open();
    const letter = { id: "d1", consumer: "c", seq: 2, error: "boom", attempts: 5, failedAt: START.toISOString() };
    await log.addDeadLetter(letter);
    await log.addDeadLetter({ ...letter, id: "d2", consumer: "other" });
    expect(await log.listDeadLetters("c")).toEqual([letter]);
    expect(await log.listDeadLetters()).toHaveLength(2);
    await storage.close();
  });
});

describe("a commit hook", () => {
  test("runs after commit and is dropped by a rollback", async () => {
    const { storage } = await open();
    const uow = (await storage.unitOfWork()) as unknown as { afterCommit(fn: () => void): void; commit(): Promise<void>; rollback(): Promise<void> };
    const ran: string[] = [];
    uow.afterCommit(() => ran.push("rolled back"));
    await uow.rollback();
    uow.afterCommit(() => ran.push("committed"));
    expect(ran).toEqual([]);
    await uow.commit();
    expect(ran).toEqual(["committed"]);
    await storage.close();
  });
});

describe("a store made before the event tables", () => {
  test.skipIf(ON_SERVER)("gets them on open", async () => {
    const file = join(dir, "old.db").replaceAll("\\", "/");
    const first = await openStorage(`${SCHEME}:${file}`, {});
    await first.createSchema();
    await first.close();
    const old = new Database(file);
    for (const name of ["events", "event_consumers", "event_dead_letters"]) {
      old.run(`drop table ${name}`);
    }
    old.close();
    const again = (await openStorage(`${SCHEME}:${file}`, {})) as MikroStorage;
    await again.createSchema();
    expect(await (await again.eventLog()).head()).toBe(0);
    await again.close();
  });
});
