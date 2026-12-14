import { afterEach, describe, expect, it } from "bun:test";
import { join } from "node:path";
import type { BusEvent } from "../../packages/event-bus/src";
import { createStoredBus, type StoredBus } from "../../packages/storage/src/StoredBus";
import type { MikroSessionUnitOfWork } from "../../packages/storage/src/orm/mikro/UnitOfWork";
import { event } from "./BusContract";
import { ON_SERVER, openTestStore, type TestStore, until } from "./StoreSupport";

const WAKE_BUDGET_MS = 250;
const LISTENER_NAME = "ah_events_listener";

let store: TestStore | null = null;
let bus: StoredBus | null = null;
let child: ReturnType<typeof Bun.spawn> | null = null;

afterEach(async () => {
  child?.kill();
  child = null;
  await bus?.close();
  bus = null;
  await store?.close();
  store = null;
});

type Sql = { execute(sql: string, params?: unknown[]): Promise<unknown> };

/** The raw connection of the store: a statement outside the event log's repository (so it sends no NOTIFY). */
const sqlOf = (opened: TestStore): Sql => (opened.storage as unknown as { mikro: { em: { getConnection(): Sql } } }).mikro.em.getConnection();

/** Resolves with the next event of a subscription and the time it arrived. */
async function nextEvent(source: StoredBus): Promise<{ one: BusEvent; at: number }> {
  const iterator = source.subscribe(["proc.*"])[Symbol.asyncIterator]();
  const next = await Promise.race([iterator.next(), Bun.sleep(10_000).then(() => "STALE: no event")]);
  await iterator.return?.();
  if (typeof next === "string") {
    throw new Error(next);
  }
  return { one: next.value as BusEvent, at: Date.now() };
}

describe.skipIf(!ON_SERVER)("StoredBus LISTEN/NOTIFY wake-up (PostgreSQL)", () => {
  it("another process's event reaches a subscriber within 250 ms with pollMs 60 s", async () => {
    store = await openTestStore();
    bus = await createStoredBus(store.storage, { pollMs: 60_000 });
    const arrival = nextEvent(bus);
    child = Bun.spawn(["bun", join(import.meta.dir, "ProcessPublisherPg.ts"), store.url, store.schema ?? "", "7"], { stdout: "pipe", stderr: "pipe" });
    const out = await new Response(child.stdout as ReadableStream).text();
    const done = JSON.parse(out.trim().split("\n").pop() ?? "{}") as { doneAt: number };
    const { one, at } = await arrival;
    expect(one.subject).toBe("7");
    expect(at - done.doneAt).toBeLessThanOrEqual(WAKE_BUDGET_MS);
  });

  it("a killed listener connection is replaced and one wake catches up", async () => {
    store = await openTestStore();
    bus = await createStoredBus(store.storage, { pollMs: 60_000 });
    const arrival = nextEvent(bus);
    const sql = sqlOf(store);
    await Bun.sleep(100); // the subscription has read its starting head
    await sql.execute("select pg_terminate_backend(pid) from pg_stat_activity where application_name = ? and datname = current_database()", [LISTENER_NAME]);
    // appended while no connection listens, and without a NOTIFY: only the catch-up wake after the reconnect finds it
    const table = `"${(store.schema ?? "public").replaceAll('"', '""')}".events`;
    await sql.execute(`insert into ${table} (id, type, source, subject, time, data) values (?, ?, ?, ?, ?, ?::json)`, ["evt_raw_1", "proc.raw", "test", "raw", new Date().toISOString(), "{}"]);
    const { one } = await arrival;
    expect(one.subject).toBe("raw");
  });

  it.each([
    ["commit", 1],
    ["rollback", 0],
  ])("on %s the listener hears %d wake(s)", async (name, expected) => {
    store = await openTestStore();
    let wakes = 0;
    const stop = await store.storage.eventWake?.(() => {
      wakes += 1;
    });
    expect(stop).toBeDefined();
    const uow = (await store.storage.unitOfWork()) as unknown as MikroSessionUnitOfWork;
    await uow.eventLog.append({ ...event("a.in_unit"), id: `evt_${name}`, time: new Date().toISOString() });
    await Bun.sleep(200);
    expect(wakes).toBe(0); // nothing is delivered before the commit
    await (name === "commit" ? uow.commit() : uow.rollback());
    await Bun.sleep(300);
    expect(wakes).toBe(expected);
    stop?.();
  });

  it("a store without a listener port still delivers by the poll", async () => {
    store = await openTestStore();
    bus = await createStoredBus(store.storage, { pollMs: 50, wake: async () => await Promise.reject(new Error("no LISTEN here")) });
    const arrival = nextEvent(bus);
    await until(async () => (await bus?.head()) === 0);
    await sqlOf(store).execute(`insert into "${store.schema ?? "public"}".events (id, type, source, subject, time, data) values (?, ?, ?, ?, ?, ?::json)`, ["evt_raw_2", "proc.raw", "test", "polled", new Date().toISOString(), "{}"]);
    expect((await arrival).one.subject).toBe("polled");
  });
});
