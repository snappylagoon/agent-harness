import { afterEach, describe, expect, it } from "bun:test";
import { type BusEvent, EventType, isBusGap } from "../../packages/event-bus/src";
import { createStoredBus, type StoredBus, type StoredBusOptions } from "../../packages/storage/src/StoredBus";
import type { MikroSessionUnitOfWork } from "../../packages/storage/src/orm/mikro/UnitOfWork";
import { busContract, event, take } from "./BusContract";
import { inLog, openTestStore, type TestStore, until } from "./StoreSupport";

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

busContract("StoredBus", async () => {
  const store = await openTestStore();
  const bus = await createStoredBus(store.storage, { pollMs: 50 });
  return {
    bus,
    trimTo: (floor) => bus.trimTo(floor),
    close: async () => {
      await bus.close();
      await store.close();
    },
  };
});

describe("StoredBus publish within a unit", () => {
  const unitOf = async (store: TestStore): Promise<MikroSessionUnitOfWork> => (await store.storage.unitOfWork()) as unknown as MikroSessionUnitOfWork;

  it("rejects app-local navigation commands at the durable publish boundary", async () => {
    const { bus } = await setup();
    await expect(bus.publish(event(EventType.UiWorkspaceNavigationRequested))).rejects.toThrow("app-local");
    expect(await bus.head()).toBe(0);
  });

  it.each([
    ["commit", true],
    ["rollback", false],
  ])("on %s", async (_name, commit) => {
    const { store, bus } = await setup({ pollMs: 60_000 });
    const stop = new AbortController();
    const iterator = bus.subscribe(["**"], { signal: stop.signal })[Symbol.asyncIterator]();
    let arrived: BusEvent | undefined;
    const pending = iterator.next().then((next) => {
      arrived = next.value as BusEvent;
    });
    await Bun.sleep(100);
    const uow = await unitOf(store);
    await bus.publish(event("a.in_unit"), uow);
    await Bun.sleep(100);
    expect(arrived).toBeUndefined();
    if (commit) {
      await uow.commit();
      await pending;
      expect(arrived?.type).toBe("a.in_unit");
    } else {
      await uow.rollback();
      await Bun.sleep(100);
      expect(arrived).toBeUndefined();
      expect(await bus.head()).toBe(0);
    }
    stop.abort();
    await pending;
  });
});

describe("StoredBus replay during caller work", () => {
  it.each([true, false])("pending append commit=%s is never exposed before settlement", async (commit) => {
    const { store, bus } = await setup({ pollMs: 60_000 });
    await bus.publish(event("a.committed"));
    const uow = await store.storage.unitOfWork() as unknown as MikroSessionUnitOfWork;
    await bus.publish(event("a.pending"), uow);
    const stop = new AbortController();
    const iterator = bus.subscribe(["**"], { after: 0, signal: stop.signal })[Symbol.asyncIterator]();
    let result: IteratorResult<BusEvent | import("@agent-harness/event-bus").BusGap> | undefined;
    const pending = iterator.next().then(value => { result = value; });
    await Bun.sleep(30);
    expect(result).toBeUndefined();
    if (commit) await uow.commit(); else await uow.rollback();
    await pending;
    expect((result?.value as BusEvent).type).toBe("a.committed");
    if (commit) expect((await iterator.next()).value).toMatchObject({ type: "a.pending" });
    expect((await bus.read(["**"], 0, 10)).events.map(value => value.type)).toEqual(commit ? ["a.committed", "a.pending"] : ["a.committed"]);
    stop.abort();
    await iterator.return?.();
  });

  it.each(["abort", "close"])("%s ends a subscription waiting for a transaction without settling writer work", async (action) => {
    const { store, bus } = await setup({ pollMs: 60_000 });
    const uow = await store.storage.unitOfWork() as unknown as MikroSessionUnitOfWork;
    await bus.publish(event("a.pending"), uow);
    const stop = new AbortController();
    const iterator = bus.subscribe(["**"], { after: 0, signal: stop.signal })[Symbol.asyncIterator]();
    const pending = iterator.next();
    await Bun.sleep(30);
    if (action === "abort") stop.abort(); else await bus.close();
    expect((await pending).done).toBe(true);
    expect(uow.pending).toBe(true);
    await uow.rollback();
    expect(await inLog(store.storage, log => log.head())).toBe(0);
  });
});

describe("StoredBus retention", () => {
  it.each([
    ["count", { maxEvents: 3 }, 3],
    ["age", { maxAgeMs: 1000 }, 3],
  ])("by %s raises the floor and an old cursor gets a gap", async (kind, retention, floor) => {
    let nowMs = Date.parse("2026-01-01T00:00:00Z");
    const { bus } = await setup({ ...retention, now: () => nowMs });
    if (kind === "age") {
      await bus.publish(event("a.old"));
      await bus.publish(event("a.old"));
      nowMs += 5000;
      await bus.publish(event("a.new"));
    } else {
      for (let i = 0; i < 5; i += 1) {
        await bus.publish(event("a.n"));
      }
    }
    await bus.trim();
    const page = await bus.read(["**"], 0, 10);
    expect(page.floor).toBe(floor);
    expect(page.events[0]?.seq).toBe(floor);
    const [first] = await take(bus.subscribe(["**"], { after: 0 })[Symbol.asyncIterator](), 1);
    expect(isBusGap(first)).toBe(true);
  });
});

describe("StoredBus consumers", () => {
  const collect = (seqs: number[]) => (e: BusEvent): void => {
    seqs.push(e.seq);
  };

  it("keeps the offset across a restart of the consumer", async () => {
    const { bus } = await setup();
    const seen: number[] = [];
    for (let i = 0; i < 2; i += 1) {
      await bus.publish(event("a.n"));
    }
    const first = await bus.consumer("c1", ["**"], collect(seen), { startAt: "start" });
    await first.settled();
    await first.stop();
    await bus.publish(event("a.n"));
    const second = await bus.consumer("c1", ["**"], collect(seen), { startAt: "start" });
    await until(() => seen.length === 3);
    await second.stop();
    expect(seen).toEqual([1, 2, 3]);
  });

  it("retries, then writes a dead letter row", async () => {
    const { store, bus } = await setup();
    await bus.publish(event("a.n"));
    let calls = 0;
    const handle = await bus.consumer(
      "bad",
      ["**"],
      () => {
        calls += 1;
        throw new Error("boom");
      },
      { startAt: "start", maxAttempts: 2, retryDelaysMs: [1] },
    );
    await handle.settled();
    await handle.stop();
    const letters = await inLog(store.storage, async (log) => await log.listDeadLetters("bad"));
    expect(calls).toBe(2);
    expect(letters.map((l) => [l.seq, l.attempts, l.error])).toEqual([[1, 2, "boom"]]);
  });

  const twoBuses = async (a: StoredBusOptions, b: StoredBusOptions) => {
    const { store, bus: busA } = await setup(a);
    const other = await store.another();
    const busB = await createStoredBus(other, { pollMs: 50, ...b });
    buses.push(busB);
    return { store, busA, busB };
  };

  it("two buses on one store run one consumer; the other takes over when the holder closes", async () => {
    const { busA, busB } = await twoBuses({ leaseMs: 400, renewMs: 50 }, { leaseMs: 400, renewMs: 50 });
    const byA: number[] = [];
    const byB: number[] = [];
    await busA.consumer("shared", ["**"], collect(byA), { startAt: "start" });
    await until(async () => (await busA.head()) === 0);
    await busB.consumer("shared", ["**"], collect(byB), { startAt: "start" });
    for (let i = 0; i < 4; i += 1) {
      await busA.publish(event("a.n"));
    }
    await until(() => byA.length + byB.length === 4);
    expect([byA, byB].filter((one) => one.length > 0)).toHaveLength(1);
    const holder = byA.length > 0 ? busA : busB;
    const survivor = holder === busA ? byB : byA;
    await holder.close();
    await (holder === busA ? busB : busA).publish(event("a.n"));
    await until(() => survivor.length > 0);
    expect(survivor).toEqual([5]);
  });

  it("a consumer that lost its lease cannot advance the offset", async () => {
    const { store, busA, busB } = await twoBuses({ leaseMs: 200, renewMs: 1_000_000 }, { leaseMs: 5000, renewMs: 50 });
    const byA: number[] = [];
    const byB: number[] = [];
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await busA.publish(event("a.n"));
    await busA.consumer(
      "lost",
      ["**"],
      async (e) => {
        byA.push(e.seq);
        await gate;
      },
      { startAt: "start" },
    );
    await until(() => byA.length === 1);
    await busB.consumer("lost", ["**"], collect(byB), { startAt: "start" });
    await busA.publish(event("a.n"));
    await until(() => byB.length === 2);
    const offset = async (): Promise<number | undefined> => (await inLog(store.storage, async (log) => await log.loadConsumer("lost")))?.lastSeq;
    expect(await offset()).toBe(2);
    release();
    await Bun.sleep(150);
    await busA.publish(event("a.n"));
    await until(() => byB.length === 3);
    expect(byA).toEqual([1]);
    expect(await offset()).toBe(3);
  });
});
