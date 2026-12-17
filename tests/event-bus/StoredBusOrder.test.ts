import { afterEach, describe, expect, it } from "bun:test";
import type { BusEvent } from "../../packages/event-bus/src";
import { createStoredBus, type StoredBus, type StoredBusOptions } from "../../packages/storage/src/StoredBus";
import type { MikroSessionUnitOfWork } from "../../packages/storage/src/orm/mikro/UnitOfWork";
import { event, take } from "./BusContract";
import { ON_SERVER, openTestStore, type TestStore, until } from "./StoreSupport";

const stores: TestStore[] = [];
const buses: StoredBus[] = [];

afterEach(async () => {
  for (const bus of buses.splice(0)) {
    await bus.close();
  }
  for (const store of stores.splice(0)) {
    await store.close();
  }
});

async function setup(options: StoredBusOptions = {}): Promise<{ store: TestStore; bus: StoredBus }> {
  const store = await openTestStore();
  stores.push(store);
  const bus = await createStoredBus(store.storage, { pollMs: 50, ...options });
  buses.push(bus);
  return { store, bus };
}

const unitOf = async (store: TestStore): Promise<MikroSessionUnitOfWork> => (await store.storage.unitOfWork()) as unknown as MikroSessionUnitOfWork;
const seqs = (events: readonly (BusEvent | { kind: string })[]): number[] => events.map((one) => (one as BusEvent).seq);

describe.skipIf(!ON_SERVER)("StoredBus commit order (PostgreSQL)", () => {
  it("a later-committed lower seq is delivered (PostgreSQL)", async () => {
    const { store, bus } = await setup({ holeWaitMs: 2000 });
    const stop = new AbortController();
    const iterator = bus.subscribe(["**"], { after: 0, signal: stop.signal })[Symbol.asyncIterator]();
    const early = await unitOf(store);
    await bus.publish(event("a.early"), early); // seq 1, held open
    await bus.publish(event("a.late")); // seq 2, committed first
    const received = take(iterator, 2);
    await Bun.sleep(300); // the reader sees seq 2 but must wait for seq 1
    await early.commit();
    expect(seqs(await received)).toEqual([1, 2]);
    stop.abort();
    await iterator.return?.();
  });

  it("a durable consumer does not skip a late lower seq", async () => {
    const { store, bus } = await setup({ holeWaitMs: 2000 });
    const handled: number[] = [];
    const handle = await bus.consumer("order", ["**"], (one) => {
      handled.push(one.seq);
    }, { startAt: "start" });
    const early = await unitOf(store);
    await bus.publish(event("a.early"), early);
    await bus.publish(event("a.late"));
    await Bun.sleep(300);
    expect(handled).toEqual([]);
    await early.commit();
    await until(() => handled.length === 2);
    expect(handled).toEqual([1, 2]);
    await handle.stop();
  });
});

describe("StoredBus holes", () => {
  /** Three committed events, then seq `missing` removed: the same shape a rolled-back seq leaves on PostgreSQL. */
  async function withHole(clock: { now: number }, missing = 2): Promise<StoredBus> {
    const { store, bus } = await setup({ now: () => clock.now, holeWaitMs: 3000 });
    for (const name of ["a.one", "a.two", "a.three"]) {
      await bus.publish(event(name));
    }
    const uow = await unitOf(store);
    await (uow as unknown as { unit: { use<T>(work: (em: { execute(sql: string): Promise<unknown> }) => Promise<T>): Promise<T> } }).unit.use(
      async (em) => await em.execute(`delete from events where seq = ${missing}`),
    );
    await uow.commit();
    return bus;
  }

  it.each([
    ["is waited for while the newer event is young", 2999, [1], 1],
    ["is passed once the newer event is older than holeWaitMs", 3001, [1, 3], 3],
  ])("a rolled-back seq does not stall readers beyond holeWaitMs: the hole %s", async (_name, elapsed, expected, head) => {
    const clock = { now: 1_000_000 };
    const bus = await withHole(clock);
    clock.now += elapsed;
    const page = await bus.read(["**"], 0, 10);
    expect(seqs(page.events)).toEqual(expected);
    expect(page.head).toBe(head);
  });

  it.each([
    ["is waited for while the first event is young", 2999, [], 0],
    ["is passed once the first event is older than holeWaitMs", 3001, [2, 3], 3],
  ])("a seq missing before the first row is a hole too, not a trim: the hole %s", async (_name, elapsed, expected, head) => {
    const clock = { now: 3_000_000 };
    const bus = await withHole(clock, 1);
    clock.now += elapsed;
    const page = await bus.read(["**"], 0, 10);
    expect(seqs(page.events)).toEqual(expected);
    expect(page.head).toBe(head);
    if (expected.length === 0) expect(page.floor).toBe(1); // a held read reports no gap
  });

  it("a subscriber is released by the wait running out, not by a publish", async () => {
    const clock = { now: 2_000_000 };
    const bus = await withHole(clock);
    const stop = new AbortController();
    const iterator = bus.subscribe(["**"], { after: 0, signal: stop.signal })[Symbol.asyncIterator]();
    const received = take(iterator, 2);
    await Bun.sleep(250);
    clock.now += 3001;
    expect(seqs(await received)).toEqual([1, 3]);
    stop.abort();
    await iterator.return?.();
  });
});
