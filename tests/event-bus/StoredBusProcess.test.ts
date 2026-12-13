import { afterEach, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { type BusEvent } from "../../packages/event-bus/src";
import { createStoredBus } from "../../packages/storage/src/StoredBus";
import { ON_SERVER, openTestStore, type TestStore } from "./StoreSupport";

const POLL_MS = 100;
const START_TOLERANCE_MS = 500;

let store: TestStore | null = null;
let child: ReturnType<typeof Bun.spawn> | null = null;

afterEach(async () => {
  child?.kill();
  child = null;
  await store?.close();
  store = null;
});

describe.skipIf(ON_SERVER)("StoredBus across processes", () => {
  it("events another process publishes reach a subscriber in order within two poll intervals", async () => {
    store = await openTestStore();
    const bus = await createStoredBus(store.storage, { pollMs: POLL_MS });
    const iterator = bus.subscribe(["proc.*"])[Symbol.asyncIterator]();
    const arrived: { seq: number; subject: string | null; at: number }[] = [];
    const reading = (async () => {
      while (arrived.length < 3) {
        const next = await iterator.next();
        if (next.done) {
          return;
        }
        const one = next.value as BusEvent;
        arrived.push({ seq: one.seq, subject: one.subject, at: Date.now() });
      }
    })();
    child = Bun.spawn(["bun", join(import.meta.dir, "ProcessPublisher.ts"), store.url, "3"], { stdout: "pipe", stderr: "pipe" });
    const out = await new Response(child.stdout as ReadableStream).text();
    const done = JSON.parse(out.trim().split("\n").pop() ?? "{}") as { doneAt: number };
    const timeout = Bun.sleep(10_000).then(() => "STALE: the subscriber did not see the events");
    expect(await Promise.race([reading.then(() => "ok"), timeout])).toBe("ok");
    expect(arrived.map((one) => one.subject)).toEqual(["1", "2", "3"]);
    expect((arrived[2]?.at ?? 0) - done.doneAt).toBeLessThanOrEqual(2 * POLL_MS + START_TOLERANCE_MS);
    await iterator.return?.();
    await bus.close();
  });
});
