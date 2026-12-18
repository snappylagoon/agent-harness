import { describe, expect, test } from "bun:test";

import { isAgentError } from "@agent-harness/client-sdk";
import { EventType } from "@agent-harness/event-bus";
import type { BusEvent } from "@agent-harness/event-bus";

import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import type { DemoOptions } from "@agent-harness/app/demo/Backend";

// The demo's event bus: events.subscribe / events.read and the watches are views over one log with real seq cursors, `after`, a gap marker
// and fault injection that acts on delivery only. One behaviour per test.

const world = (options: DemoOptions = {}) => {
  const demo = createDemoBackend({ validate: true, ...options });
  const put = (subject: string, n: number, type: string = EventType.SessionUpdated) => demo.bus.publish({ type, source: "host", subject, data: { n } });
  const open = (after?: string) => demo.client.events.subscribe({ types: ["session.*"], ...(after === undefined ? {} : { after }) });
  return { demo, put, open };
};

type Item = { seq?: number; kind?: string; floor?: number; head?: number };

/** The next `count` items of a stream, with a timeout so a missing event fails the test instead of hanging it. */
async function take(stream: AsyncIterable<unknown>, count: number): Promise<Item[]> {
  const out: Item[] = [];
  const iterator = stream[Symbol.asyncIterator]();
  const deadline = new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`only ${out.length} of ${count} items`)), 1500));
  while (out.length < count) {
    const next = await Promise.race([iterator.next(), deadline]);
    if (next.done === true) {
      break;
    }
    out.push(next.value as Item);
  }
  return out;
}

const asGap = (item: unknown): Item | null => ((item as Item).kind === "gap" ? { kind: "gap", floor: (item as Item).floor, head: (item as Item).head } : null);

const seqs = (items: Item[]): (number | undefined)[] => items.map((item) => item.seq);

describe("events.subscribe", () => {
  test("after replays the missed events in order, once, then goes live", async () => {
    const { demo, put, open } = world();
    for (let n = 1; n <= 3; n += 1) {
      await put("s", n);
    }
    const stream = open("1");
    await put("s", 4);
    expect(seqs(await take(stream, 3))).toEqual([2, 3, 4]);
    await stream.close();
    expect((await demo.client.events.read({ types: ["session.*"] })).events.length).toBe(4);
  });

  test("no after: only live events, and the head is where the log is", async () => {
    const { demo, put, open } = world();
    await put("s", 1);
    await put("s", 2);
    const stream = open();
    await put("s", 3);
    expect(seqs(await take(stream, 1))).toEqual([3]);
    await stream.close();
    expect(await demo.bus.head()).toBe(3);
  });

  test("a retention-forced gap is the first item, with the floor and the head", async () => {
    const { put, open } = world({ retention: { maxEvents: 2 } });
    for (let n = 1; n <= 5; n += 1) {
      await put("s", n);
    }
    const stream = open("1");
    expect(asGap((await take(stream, 1))[0])).toEqual({ kind: "gap", floor: 4, head: 5 });
    await put("s", 6);
    expect(seqs(await take(stream, 1))).toEqual([6]);
    await stream.close();
  });

  test("a bad cursor is refused", async () => {
    const { open } = world();
    expect(await open("1|a").next().then(() => "ok", (error: unknown) => (isAgentError(error) ? error.code : "other"))).toBe("invalid_cursor");
  });
});

describe("faults act on delivery only", () => {
  const is = (...wanted: number[]) => (event: BusEvent) => wanted.includes(event.seq);
  const cases: { name: string; faults: Parameters<ReturnType<typeof world>["demo"]["faults"]["set"]>[0]; delivered: number[] }[] = [
    { name: "drop", faults: { drop: is(2) }, delivered: [1, 3] },
    { name: "duplicate", faults: { duplicate: is(2) }, delivered: [1, 2, 2, 3] },
    { name: "reorder within a subject", faults: { reorder: is(1) }, delivered: [2, 1, 3] },
    { name: "delay", faults: { delay: () => 20 }, delivered: [1, 2, 3] },
  ];
  test.each(cases)("$name", async ({ faults, delivered }) => {
    const { demo, put, open } = world();
    demo.faults.set(faults);
    const stream = open();
    for (let n = 1; n <= 3; n += 1) {
      await put("s", n);
    }
    expect(seqs(await take(stream, delivered.length))).toEqual(delivered);
    await stream.close();
    expect((await demo.client.events.read({ types: ["session.*"] })).events.map((event) => event.seq)).toEqual([1, 2, 3]);
  });
});

describe("dropped connections", () => {
  test("the stream ends with a transport error and a new subscribe with after=last loses nothing", async () => {
    const { demo, put, open } = world();
    const first = open();
    await put("s", 1);
    expect(seqs(await take(first, 1))).toEqual([1]);
    const last = first.cursor;
    const ended = first.next().then(() => "ok", (error: unknown) => (isAgentError(error) ? error.code : "other"));
    demo.faults.dropConnections();
    expect(await ended).toBe("network_error");
    await put("s", 2);
    await put("s", 3);
    const again = open(last ?? undefined);
    expect(seqs(await take(again, 2))).toEqual([2, 3]);
    await again.close();
  });
});

describe("the watches", () => {
  test("sessions.watch carries the seq of the log as its cursor, not a counter of its own", async () => {
    const { demo, put } = world();
    for (let n = 1; n <= 5; n += 1) {
      await put("s", n);
    }
    const watch = demo.client.sessions.watch({});
    await demo.client.sessions.create({ title: "t" });
    const [change] = (await take(watch, 1)) as { change?: string }[];
    expect(change?.change).toBe("created");
    expect(watch.cursor).toBe("6");
    await watch.close();
  });

  test("sessions.watch after the last cursor replays what was missed", async () => {
    const { demo } = world();
    await demo.client.sessions.create({ title: "a" });
    const second = await demo.client.sessions.create({ title: "b" });
    const watch = demo.client.sessions.watch({ after: "1" });
    const [change] = (await take(watch, 1)) as { session?: { id?: string } }[];
    expect(change?.session?.id).toBe(second.session.id);
    await watch.close();
  });
});

describe("turns.follow fault hook", () => {
  test("fails mid-way once, and a follow after the last cursor finishes the feed", async () => {
    const { demo } = world();
    const { session } = await demo.client.sessions.create({ title: "t" });
    const started = await demo.client.turns.start({ sessionId: session.id, message: "hello" });
    const turnId = started.turn!.id;
    demo.faults.failFollowAfter(2);
    const first = demo.client.turns.follow({ sessionId: session.id, turnId });
    expect((await take(first, 2)).length).toBe(2);
    const failure = await first.next().then(() => "ok", (error: unknown) => (isAgentError(error) ? error.code : "other"));
    expect(failure).toBe("network_error");
    const rest = demo.client.turns.follow({ sessionId: session.id, turnId, ...(first.cursor === null ? {} : { after: first.cursor }) });
    let lines = 0;
    for await (const _line of rest) {
      lines += 1;
    }
    expect(lines).toBeGreaterThan(0);
  });
});

describe("the library folders publish workspace.folders_changed", () => {
  test.each(["add", "remove"] as const)("workspace.folders.%s", async (method) => {
    const { demo } = world();
    const path = String.raw`C:\Work\notes`;
    if (method === "remove") {
      await demo.client.workspace.folders.add({ path });
    }
    const count = async (): Promise<number> => (await demo.client.events.read({ types: [EventType.WorkspaceFoldersChanged] })).events.length;
    const before = await count();
    await demo.client.workspace.folders[method]({ path });
    expect(await count()).toBe(before + 1);
  });
});
