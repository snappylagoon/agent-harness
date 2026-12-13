import { describe, expect, it } from "bun:test";
import { type BusEvent, isBusGap, MemoryBus } from "../../packages/event-bus/src";
import { busContract, event, take, tick } from "./BusContract";

busContract("MemoryBus", () => {
  const bus = new MemoryBus();
  return { bus, trimTo: (floor) => bus.trimTo(floor) };
});

describe("MemoryBus retention", () => {
  it("keeps at most maxEvents and raises the floor", async () => {
    const bus = new MemoryBus({ retention: { maxEvents: 3 } });
    for (let i = 0; i < 5; i += 1) {
      await bus.publish(event("a.n"));
    }
    const page = await bus.read(["**"], 0, 10);
    expect(page.events.map((e) => e.seq)).toEqual([3, 4, 5]);
    expect(page.floor).toBe(3);
  });

  it("drops events older than maxAgeMs by the injected clock", async () => {
    let nowMs = Date.parse("2026-01-01T00:00:00Z");
    const bus = new MemoryBus({ retention: { maxAgeMs: 1000 }, now: () => nowMs });
    await bus.publish(event("a.old"));
    nowMs += 2000;
    await bus.publish(event("a.new"));
    const page = await bus.read(["**"], 0, 10);
    expect(page.events.map((e) => e.type)).toEqual(["a.new"]);
    expect(page.floor).toBe(2);
  });

  it("an emptied log has floor head + 1, so the next cursor of an old reader is a gap", async () => {
    const bus = new MemoryBus();
    await bus.publish(event("a.n"));
    bus.trimTo(2);
    expect(bus.floor()).toBe(2);
    const first = await take(bus.subscribe(["**"], { after: 0 })[Symbol.asyncIterator](), 1);
    expect(isBusGap(first[0])).toBe(true);
  });
});

describe("MemoryBus bounded reading", () => {
  it("a subscriber that fell behind gets one gap, not the lost events", async () => {
    const bus = new MemoryBus({ retention: { maxEvents: 100 } });
    const iterator = bus.subscribe(["**"], { after: 0 })[Symbol.asyncIterator]();
    for (let i = 0; i < 10_000; i += 1) {
      await bus.publish(event("a.n"));
    }
    const [first] = await take(iterator, 1);
    expect(first).toEqual({ kind: "gap", floor: 9901, head: 10_000 });
    const pending = take(iterator, 1);
    await tick();
    await bus.publish(event("a.next"));
    expect(((await pending)[0] as BusEvent).seq).toBe(10_001);
    await iterator.return?.();
  });
});

describe("MemoryBus fault injection", () => {
  const collect = async (bus: MemoryBus, count: number): Promise<number[]> => {
    const iterator = bus.subscribe(["**"], { after: 0 })[Symbol.asyncIterator]();
    const items = await take(iterator, count);
    await iterator.return?.();
    return items.map((item) => (item as BusEvent).seq);
  };

  it("drop and duplicate change the delivery, never the log", async () => {
    const bus = new MemoryBus();
    for (let i = 0; i < 3; i += 1) {
      await bus.publish(event("a.n"));
    }
    bus.faults = { drop: (e) => e.seq === 2, duplicate: (e) => e.seq === 3 };
    expect(await collect(bus, 3)).toEqual([1, 3, 3]);
    expect((await bus.read(["**"], 0, 10)).events.map((e) => e.seq)).toEqual([1, 2, 3]);
  });

  it("delay waits through the injected sleep and keeps the order", async () => {
    const waits: number[] = [];
    const bus = new MemoryBus({
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    await bus.publish(event("a.n"));
    await bus.publish(event("a.n"));
    bus.faults = { delay: (e) => (e.seq === 1 ? 250 : 0) };
    expect(await collect(bus, 2)).toEqual([1, 2]);
    expect(waits).toEqual([250]);
  });
});
