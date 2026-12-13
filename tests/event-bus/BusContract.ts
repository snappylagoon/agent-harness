import { describe, expect, it } from "bun:test";
import {
  type Bus,
  type BusEvent,
  type BusGap,
  fromWire,
  gapFromWire,
  gapToWire,
  isBusGap,
  type NewEvent,
  toWire,
} from "../../packages/event-bus/src";

export type BusHarness = {
  bus: Bus;
  /** Forces the retention: drops every event with seq below `floor`, so the floor becomes `floor`. */
  trimTo?(floor: number): Promise<void> | void;
  close?(): Promise<void> | void;
};

export const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

export function event(type: string, subject: string | null = null): NewEvent {
  return { type, source: "test", subject, data: {} };
}

export async function take(iterator: AsyncIterator<BusEvent | BusGap>, count: number): Promise<(BusEvent | BusGap)[]> {
  const items: (BusEvent | BusGap)[] = [];
  while (items.length < count) {
    const next = await iterator.next();
    if (next.done) {
      break;
    }
    items.push(next.value);
  }
  return items;
}

/** The cases every `Bus` must pass. A new implementation (StoredBus) calls this with its own `makeBus`. */
export function busContract(name: string, makeBus: () => Promise<BusHarness> | BusHarness): void {
  describe(`${name} bus contract`, () => {
    const withBus = async (body: (harness: BusHarness) => Promise<void>): Promise<void> => {
      const harness = await makeBus();
      try {
        await body(harness);
      } finally {
        await harness.close?.();
      }
    };

    it("publish assigns increasing seq and moves the head", () =>
      withBus(async ({ bus }) => {
        expect(await bus.head()).toBe(0);
        await bus.publish(event("a.one"));
        await bus.publish(event("a.two"));
        const page = await bus.read(["**"], 0, 10);
        expect(page.events.map((e) => e.seq)).toEqual([1, 2]);
        expect(page.head).toBe(2);
        expect(await bus.head()).toBe(2);
        expect(page.events[0]?.id).not.toBe(page.events[1]?.id);
      }));

    it("read pages with a limit and respects the filter", () =>
      withBus(async ({ bus }) => {
        for (const type of ["a.x", "b.x", "a.y", "a.z"]) {
          await bus.publish(event(type));
        }
        const first = await bus.read(["a.*"], 0, 2);
        expect(first.events.map((e) => e.type)).toEqual(["a.x", "a.y"]);
        const second = await bus.read(["a.*"], first.events[1]!.seq, 2);
        expect(second.events.map((e) => e.type)).toEqual(["a.z"]);
        expect((await bus.read([], 0, 10)).events).toEqual([]);
      }));

    it("subscribe replays from after, then goes live", () =>
      withBus(async ({ bus }) => {
        await bus.publish(event("a.one"));
        await bus.publish(event("a.two"));
        const iterator = bus.subscribe(["**"], { after: 1 })[Symbol.asyncIterator]();
        const replayed = await take(iterator, 1);
        expect((replayed[0] as BusEvent).seq).toBe(2);
        const pending = take(iterator, 1);
        await tick();
        await bus.publish(event("a.three"));
        expect(((await pending)[0] as BusEvent).seq).toBe(3);
        await iterator.return?.();
      }));

    it("subscribe without after is live only", () =>
      withBus(async ({ bus }) => {
        await bus.publish(event("a.old"));
        const iterator = bus.subscribe(["**"], {})[Symbol.asyncIterator]();
        const pending = take(iterator, 1);
        await tick();
        await bus.publish(event("a.new"));
        expect(((await pending)[0] as BusEvent).type).toBe("a.new");
        await iterator.return?.();
      }));

    it("abort ends the iterator", () =>
      withBus(async ({ bus }) => {
        const abort = new AbortController();
        const iterator = bus.subscribe(["**"], { signal: abort.signal })[Symbol.asyncIterator]();
        const pending = iterator.next();
        await tick();
        abort.abort();
        expect((await pending).done).toBe(true);
      }));

    it("subscribe respects the filter", () =>
      withBus(async ({ bus }) => {
        const iterator = bus.subscribe(["job.*"], { after: 0 })[Symbol.asyncIterator]();
        await bus.publish(event("session.created"));
        await bus.publish(event("job.started"));
        expect(((await take(iterator, 1))[0] as BusEvent).type).toBe("job.started");
        await iterator.return?.();
      }));

    it("two subscribers are independent", () =>
      withBus(async ({ bus }) => {
        await bus.publish(event("a.one"));
        await bus.publish(event("a.two"));
        const fast = bus.subscribe(["**"], { after: 0 })[Symbol.asyncIterator]();
        const slow = bus.subscribe(["**"], { after: 1 })[Symbol.asyncIterator]();
        expect((await take(fast, 2)).map((e) => (e as BusEvent).seq)).toEqual([1, 2]);
        expect((await take(slow, 1)).map((e) => (e as BusEvent).seq)).toEqual([2]);
        await fast.return?.();
        await slow.return?.();
      }));

    it("a cursor below the floor gets a gap first, and continuing from head works", () =>
      withBus(async ({ bus, trimTo }) => {
        if (!trimTo) {
          return;
        }
        for (let i = 0; i < 5; i += 1) {
          await bus.publish(event("a.n"));
        }
        await trimTo(4);
        const iterator = bus.subscribe(["**"], { after: 1 })[Symbol.asyncIterator]();
        const [gap] = await take(iterator, 1);
        expect(isBusGap(gap)).toBe(true);
        expect(gap).toEqual({ kind: "gap", floor: 4, head: 5 });
        await iterator.return?.();

        const resumed = bus.subscribe(["**"], { after: 5 })[Symbol.asyncIterator]();
        const pending = take(resumed, 1);
        await tick();
        await bus.publish(event("a.after"));
        expect(((await pending)[0] as BusEvent).seq).toBe(6);
        await resumed.return?.();

        const page = await bus.read(["**"], 0, 10);
        expect(page.events.map((e) => e.seq)).toEqual([4, 5, 6]);
        expect(page.floor).toBe(4);
      }));

    it("the envelope round trips through the wire form", () =>
      withBus(async ({ bus }) => {
        await bus.publish({ type: "a.one", source: "host", subject: "s1", data: { session_id: "s1" } });
        const stored = (await bus.read(["**"], 0, 1)).events[0]!;
        expect(stored.time).toMatch(/^\d{4}-\d\d-\d\dT.*Z$/);
        expect(fromWire(toWire(stored))).toEqual(stored);
        expect(Object.keys(toWire(stored)).sort()).toEqual(["data", "id", "seq", "source", "subject", "time", "type"]);
        const gap: BusGap = { kind: "gap", floor: 3, head: 9 };
        expect(gapFromWire(gapToWire(gap))).toEqual(gap);
      }));
  });
}
