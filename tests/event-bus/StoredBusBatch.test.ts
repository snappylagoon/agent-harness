import { afterEach, describe, expect, it } from "bun:test";
import { CounterName, readCounters } from "@agent-harness/core/Counters";
import { EventType } from "../../packages/event-bus/src";
import { createStoredBus, type StoredBus, type StoredBusOptions, URGENT_BUS_EVENTS } from "../../packages/storage/src/StoredBus";
import type { IStorage } from "../../packages/storage/src/Storage";
import type { MikroSessionUnitOfWork } from "../../packages/storage/src/orm/mikro/UnitOfWork";
import { event } from "./BusContract";
import { inLog, openTestStore, type TestStore, until } from "./StoreSupport";

const stores: TestStore[] = [];
const buses: StoredBus[] = [];

afterEach(async () => {
  for (const bus of buses.splice(0)) await bus.close();
  for (const store of stores.splice(0)) await store.close();
});

async function setup(options: StoredBusOptions = {}, storageOf: (storage: IStorage) => IStorage = (storage) => storage): Promise<{ store: TestStore; bus: StoredBus }> {
  const store = await openTestStore();
  stores.push(store);
  const bus = await createStoredBus(storageOf(store.storage), { pollMs: 60_000, flushMs: 60_000, ...options });
  buses.push(bus);
  return { store, bus };
}

const leases = (): number => readCounters()[CounterName.LeaseAcquisitions] ?? 0;
const types = async (store: TestStore): Promise<string[]> => (await inLog(store.storage, (log) => log.read(0, 1000))).map((row) => row.type);
const NON_URGENT = "a.plain";

describe("StoredBus write-behind", () => {
  it("100 publishes commit in one batch with one lease", async () => {
    const { store, bus } = await setup();
    const before = leases();
    for (let i = 0; i < 100; i++) await bus.publish(event(NON_URGENT));
    expect(bus.buffered).toBe(100);
    expect(leases()).toBe(before);
    await bus.flush();
    expect(leases() - before).toBe(1);
    expect(bus.buffered).toBe(0);
    expect((await types(store)).length).toBe(100);
  });

  it("flushes at the event limit", async () => {
    const { store, bus } = await setup({ flushEvents: 256 });
    for (let i = 0; i < 255; i++) await bus.publish(event(NON_URGENT));
    expect(bus.buffered).toBe(255);
    await bus.publish(event(NON_URGENT));
    expect(bus.buffered).toBe(0);
    expect((await types(store)).length).toBe(256);
  });

  it("flushes by timer", async () => {
    const { store, bus } = await setup({ flushMs: 30 });
    await bus.publish(event(NON_URGENT));
    expect(bus.buffered).toBe(1);
    await until(async () => (await inLog(store.storage, (log) => log.head())) === 1);
    expect(bus.buffered).toBe(0);
  });

  it("flushMs 0 commits every publish", async () => {
    const { bus } = await setup({ flushMs: 0 });
    await bus.publish(event(NON_URGENT));
    expect(bus.buffered).toBe(0);
  });

  it.each([...URGENT_BUS_EVENTS])("%s flushes at once", async (type) => {
    const { store, bus } = await setup();
    await bus.publish(event(NON_URGENT));
    await bus.publish(event(type));
    expect(bus.buffered).toBe(0);
    expect(await types(store)).toEqual([NON_URGENT, type]);
  });

  it("the urgent set holds the turn end and ask types", () => {
    expect(URGENT_BUS_EVENTS.has(EventType.TurnEnded)).toBe(true);
    expect(URGENT_BUS_EVENTS.has(EventType.SessionQuestionAsked)).toBe(true);
    expect(URGENT_BUS_EVENTS.size).toBe(10);
  });

  it("keeps arrival order across urgent and plain events", async () => {
    const { store, bus } = await setup();
    for (const type of ["a.1", "a.2", EventType.TurnEnded, "a.3", EventType.ApprovalAsked, "a.4"]) await bus.publish(event(type));
    await bus.flush();
    expect(await types(store)).toEqual(["a.1", "a.2", EventType.TurnEnded, "a.3", EventType.ApprovalAsked, "a.4"]);
  });

  it("a batch gets consecutive seqs", async () => {
    const { store, bus } = await setup();
    for (let i = 0; i < 5; i++) await bus.publish(event(NON_URGENT));
    await bus.flush();
    const rows = await inLog(store.storage, (log) => log.read(0, 10));
    expect(rows.map((row) => row.seq)).toEqual([1, 2, 3, 4, 5]);
  });

  it("a publish within a unit is not buffered and is gone after rollback", async () => {
    const { store, bus } = await setup();
    const uow = (await store.storage.unitOfWork()) as unknown as MikroSessionUnitOfWork;
    await bus.publish(event(NON_URGENT), uow);
    expect(bus.buffered).toBe(0);
    await uow.rollback();
    expect(await bus.head()).toBe(0);
  });

  it("close flushes the buffer", async () => {
    const { store, bus } = await setup();
    await bus.publish(event(NON_URGENT));
    await bus.close();
    expect(await types(store)).toEqual([NON_URGENT]);
  });

  it("a read sees the buffered events", async () => {
    const { bus } = await setup();
    await bus.publish(event(NON_URGENT));
    expect((await bus.read(["**"], 0, 10)).events.map((row) => row.type)).toEqual([NON_URGENT]);
  });

  it("a failed flush keeps the batch and the retry appends it once", async () => {
    let failures = 0;
    const { store, bus } = await setup({}, (storage) => {
      const wrapped = Object.create(storage) as IStorage;
      wrapped.unitOfWork = async (...args) => {
        if (failures > 0) {
          failures -= 1;
          throw new Error("disk full");
        }
        return await storage.unitOfWork(...args);
      };
      return wrapped;
    });
    failures = 1;
    await bus.publish(event(NON_URGENT));
    await expect(bus.flush()).rejects.toThrow("disk full");
    expect(bus.buffered).toBe(1);
    await bus.flush();
    expect(await types(store)).toEqual([NON_URGENT]);
  });

  it("a publish after a failed flush rethrows when the retry fails again", async () => {
    let broken = false;
    const { bus } = await setup({}, (storage) => {
      const wrapped = Object.create(storage) as IStorage;
      wrapped.unitOfWork = async (...args) => {
        if (broken) throw new Error("disk full");
        return await storage.unitOfWork(...args);
      };
      return wrapped;
    });
    broken = true;
    await bus.publish(event(NON_URGENT));
    await expect(bus.flush()).rejects.toThrow("disk full");
    await expect(bus.publish(event(NON_URGENT))).rejects.toThrow("disk full");
  });

  it("after a crash the flushed events are in the store and the buffered ones are not", async () => {
    const { store, bus } = await setup();
    await bus.publish(event("a.flushed"));
    await bus.flush();
    await bus.publish(event("a.lost"));
    const other = await store.another();
    expect((await inLog(other, (log) => log.read(0, 10))).map((row) => row.type)).toEqual(["a.flushed"]);
    await bus.flush();
  });
});
