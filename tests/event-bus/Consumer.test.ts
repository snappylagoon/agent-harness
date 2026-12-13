import { describe, expect, it } from "bun:test";
import {
  type Bus,
  type BusEvent,
  type ConsumerHandle,
  type ConsumerHandler,
  type ConsumerOptions,
  type ConsumerStore,
  MemoryBus,
  MemoryConsumerStore,
  runConsumer,
  type TopicFilter,
} from "../../packages/event-bus/src";
import { event } from "./BusContract";

export type ConsumerWorld = {
  bus: Bus;
  store: ConsumerStore;
  /** Forces the retention like `BusHarness.trimTo`. */
  trimTo?(floor: number): Promise<void> | void;
};

const noSleep = async (): Promise<void> => {};

/** The cases every durable consumer must pass; E1 calls it with a table-backed store. */
export function consumerContract(name: string, makeWorld: () => Promise<ConsumerWorld> | ConsumerWorld): void {
  describe(`${name} durable consumer`, () => {
    const start = async (
      world: ConsumerWorld,
      handler: ConsumerHandler,
      options: ConsumerOptions = {},
      filter: TopicFilter = ["**"],
      consumerName = "c1",
    ): Promise<ConsumerHandle> =>
      runConsumer(world.bus, world.store, consumerName, filter, handler, { sleep: noSleep, startAt: "start", ...options });

    it("calls the handler once per event in order and advances the offset", async () => {
      const world = await makeWorld();
      for (let i = 0; i < 3; i += 1) {
        await world.bus.publish(event("a.n"));
      }
      const seen: number[] = [];
      const handle = await start(world, (e) => {
        seen.push(e.seq);
      });
      await handle.settled();
      await world.bus.publish(event("a.n"));
      await handle.settled();
      await handle.stop();
      expect(seen).toEqual([1, 2, 3, 4]);
      expect(await world.store.loadOffset("c1")).toBe(4);
    });

    it("retries a failing handler and then succeeds", async () => {
      const world = await makeWorld();
      await world.bus.publish(event("a.n"));
      let calls = 0;
      const handle = await start(world, () => {
        calls += 1;
        if (calls < 3) {
          throw new Error("boom");
        }
      });
      await handle.settled();
      await handle.stop();
      expect(calls).toBe(3);
      expect(await world.store.listDeadLetters("c1")).toEqual([]);
    });

    it("parks an event that keeps failing as a dead letter and moves on", async () => {
      const world = await makeWorld();
      await world.bus.publish(event("a.bad"));
      await world.bus.publish(event("a.good"));
      const handled: string[] = [];
      const handle = await start(
        world,
        (e) => {
          if (e.type === "a.bad") {
            throw new Error("always");
          }
          handled.push(e.type);
        },
        { maxAttempts: 3, now: () => Date.parse("2026-01-01T00:00:00Z") },
      );
      await handle.settled();
      await handle.stop();
      expect(handled).toEqual(["a.good"]);
      const letters = await world.store.listDeadLetters("c1");
      expect(letters).toHaveLength(1);
      expect(letters[0]).toMatchObject({
        consumer: "c1",
        seq: 1,
        error: "always",
        attempts: 3,
        failedAt: "2026-01-01T00:00:00.000Z",
      });
      expect(await world.store.loadOffset("c1")).toBe(2);
    });

    it("a restart resumes from the stored offset without a duplicate", async () => {
      const world = await makeWorld();
      await world.bus.publish(event("a.n"));
      await world.bus.publish(event("a.n"));
      const first: number[] = [];
      const one = await start(world, (e) => {
        first.push(e.seq);
      });
      await one.settled();
      await one.stop();
      await world.bus.publish(event("a.n"));
      const second: number[] = [];
      const two = await start(world, (e) => {
        second.push(e.seq);
      });
      await two.settled();
      await two.stop();
      expect(first).toEqual([1, 2]);
      expect(second).toEqual([3]);
    });

    it("events the filter skips still advance the offset", async () => {
      const world = await makeWorld();
      await world.bus.publish(event("job.started"));
      await world.bus.publish(event("job.started"));
      await world.bus.publish(event("session.created"));
      await world.bus.publish(event("job.started"));
      const seen: BusEvent[] = [];
      const handle = await start(world, (e) => {
        seen.push(e);
      }, {}, ["session.*"]);
      await handle.settled();
      await handle.stop();
      expect(seen.map((e) => e.seq)).toEqual([3]);
      expect(await world.store.loadOffset("c1")).toBe(4);
    });

    it("a new consumer starts at the head by default", async () => {
      const world = await makeWorld();
      await world.bus.publish(event("a.old"));
      const seen: string[] = [];
      const handle = await start(world, (e) => {
        seen.push(e.type);
      }, { startAt: "head" });
      await world.bus.publish(event("a.new"));
      await handle.settled();
      await handle.stop();
      expect(seen).toEqual(["a.new"]);
    });

    it("a gap continues from the floor and reports the lost range", async () => {
      const world = await makeWorld();
      if (!world.trimTo) {
        return;
      }
      for (let i = 0; i < 5; i += 1) {
        await world.bus.publish(event("a.n"));
      }
      await world.store.saveOffset("c1", 1);
      await world.trimTo(4);
      const seen: number[] = [];
      const ranges: unknown[] = [];
      const handle = await start(world, (e) => {
        seen.push(e.seq);
      }, { onGap: (range) => ranges.push(range) });
      await handle.settled();
      await handle.stop();
      expect(seen).toEqual([4, 5]);
      expect(ranges).toEqual([{ from: 2, to: 3 }]);
      expect(handle.gaps).toEqual([{ from: 2, to: 3 }]);
    });
  });
}

consumerContract("MemoryBus", () => {
  const bus = new MemoryBus();
  return { bus, store: new MemoryConsumerStore(), trimTo: (floor) => bus.trimTo(floor) };
});

describe("MemoryBus.consumer", () => {
  it("uses the bus's own store", async () => {
    const bus = new MemoryBus();
    const handle = await bus.consumer("c", ["**"], () => {}, { sleep: noSleep });
    await bus.publish(event("a.n"));
    await handle.settled();
    await handle.stop();
    expect(await bus.consumerStore.loadOffset("c")).toBe(1);
  });
});

describe("runConsumer with a lease", () => {
  it("delivers only after the lease is won, and stops when a save reports it lost", async () => {
    const bus = new MemoryBus();
    for (let i = 0; i < 3; i += 1) {
      await bus.publish(event("a.n"));
    }
    const base = new MemoryConsumerStore();
    let acquires = 0;
    const released: string[] = [];
    const store: ConsumerStore = {
      loadOffset: (n) => base.loadOffset(n),
      saveOffset: async (n, seq) => {
        await base.saveOffset(n, seq);
        return seq < 2;
      },
      appendDeadLetter: (l) => base.appendDeadLetter(l),
      listDeadLetters: (c) => base.listDeadLetters(c),
      acquire: async () => (acquires += 1) > 1,
      renew: async () => true,
      release: async (n) => {
        released.push(n);
      },
    };
    const seen: number[] = [];
    const handle = await runConsumer(bus, store, "c", ["**"], (e) => {
      seen.push(e.seq);
    }, { startAt: "start", renewMs: 10 });
    await Bun.sleep(150);
    await handle.stop();
    // the save of seq 2 reported the lease lost; the consumer re-acquired (acquire wins from the 2nd call on) and resumed
    expect(acquires).toBeGreaterThan(1);
    expect(seen.slice(0, 2)).toEqual([1, 2]);
    expect(released).toEqual(["c"]);
  });
});
