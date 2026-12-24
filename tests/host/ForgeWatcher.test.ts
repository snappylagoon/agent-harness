import { describe, expect, test } from "bun:test";

import { FORGE_WATCH, ForgeWatchState, ForgeWatcher, forgeBackoff, forgeCadence } from "../../packages/host/src/methods/ForgeWatcher";
import type { IForgeWatchChange, IForgeWatchRead } from "../../packages/host/src/methods/ForgeWatcher";

const KEY = { provider: "github", repo: "/r", number: 7 };
const OPEN: IForgeWatchRead = { value: { a: 1 }, checksPending: false, state: "open" };
const flush = async (): Promise<void> => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

class FakeClock {
  t = 0;
  private id = 0;
  private timers = new Map<number, { at: number; run: () => void }>();
  now = (): number => this.t;
  setTimer = (run: () => void, ms: number): unknown => { const id = ++this.id; this.timers.set(id, { at: this.t + ms, run }); return id; };
  clearTimer = (h: unknown): void => { this.timers.delete(h as number); };
  pending = (): number => this.timers.size;
  async advance(ms: number): Promise<void> {
    const end = this.t + ms;
    for (;;) {
      const next = [...this.timers.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (next === undefined) break;
      this.timers.delete(next[0]);
      this.t = Math.max(this.t, next[1].at);
      next[1].run();
      await flush();
    }
    this.t = end;
    await flush();
  }
}

function setup(reads: (n: number, signal: AbortSignal) => Promise<IForgeWatchRead> | IForgeWatchRead, maxConcurrent?: number) {
  const clock = new FakeClock();
  const published: IForgeWatchChange[] = [];
  const calls: number[] = [];
  const watcher = new ForgeWatcher({
    clock,
    random: () => 0.5,
    maxConcurrent,
    read: async (_key, signal) => { calls.push(clock.t); return reads(calls.length, signal); },
    publish: change => published.push(change),
  });
  return { clock, published, calls, watcher };
}

describe("cadence", () => {
  test.each([
    { name: "running", read: { checksPending: true, state: "open" }, ms: FORGE_WATCH.running },
    { name: "open", read: { checksPending: false, state: "open" }, ms: FORGE_WATCH.open },
    { name: "merged", read: { checksPending: false, state: "merged" }, ms: FORGE_WATCH.closed },
    { name: "closed with pending", read: { checksPending: true, state: "closed" }, ms: FORGE_WATCH.closed },
  ])("$name", ({ read, ms }) => {
    expect(forgeCadence(read)).toBe(ms);
  });

  test("the next read follows the cadence", async () => {
    const { clock, calls, watcher } = setup(() => ({ ...OPEN, checksPending: true }));
    watcher.watch(KEY, "c1");
    await flush();
    await clock.advance(FORGE_WATCH.running - 1);
    expect(calls.length).toBe(1);
    await clock.advance(1);
    expect(calls.length).toBe(2);
  });
});

describe("backoff", () => {
  test.each([
    { failures: 1, ms: 120_000 },
    { failures: 2, ms: 240_000 },
    { failures: 3, ms: 480_000 },
    { failures: 4, ms: FORGE_WATCH.failureCap },
    { failures: 9, ms: FORGE_WATCH.failureCap },
  ])("$failures failures wait $ms", ({ failures, ms }) => {
    expect(forgeBackoff(FORGE_WATCH.open, failures)).toBe(ms);
  });

  test("doubles per failure and resets on success", async () => {
    let fail = true;
    const { clock, calls, watcher } = setup(() => { if (fail) throw new Error("x"); return OPEN; });
    watcher.watch(KEY, "c1");
    await flush();
    expect(watcher.stateOf(KEY)).toBe(ForgeWatchState.Backoff);
    await clock.advance(119_999);
    expect(calls.length).toBe(1);
    await clock.advance(1);
    expect(calls.length).toBe(2);
    await clock.advance(239_999);
    expect(calls.length).toBe(2);
    fail = false;
    await clock.advance(1);
    expect(calls.length).toBe(3);
    expect(watcher.stateOf(KEY)).toBe(ForgeWatchState.Scheduled);
    await clock.advance(FORGE_WATCH.open);
    expect(calls.length).toBe(4);
  });
});

describe("change detection", () => {
  test("baseline publishes nothing, equal hash publishes nothing, changes publish with growing revision", async () => {
    const values = [{ a: 1, b: 2 }, { b: 2, a: 1 }, { a: 2, b: 2 }, { a: 3, b: 2 }];
    const { clock, published, watcher } = setup(n => ({ ...OPEN, value: values[n - 1] }));
    watcher.watch(KEY, "c1");
    await flush();
    expect(watcher.revisionOf(KEY)).toBe(1);
    await clock.advance(FORGE_WATCH.open);
    expect(published).toEqual([]);
    await clock.advance(FORGE_WATCH.open);
    expect(published).toEqual([{ ...KEY, revision: 2 }]);
    await clock.advance(FORGE_WATCH.open);
    expect(published.map(p => p.revision)).toEqual([2, 3]);
  });
});

describe("clients", () => {
  test("last client gone stops after 30 s", async () => {
    const { clock, calls, watcher } = setup(() => OPEN);
    watcher.watch(KEY, "c1");
    await flush();
    watcher.unwatch(KEY, "c1");
    expect(watcher.stateOf(KEY)).toBe(ForgeWatchState.Stopping);
    await clock.advance(FORGE_WATCH.stopDelay - 1);
    expect(watcher.size()).toBe(1);
    await clock.advance(1);
    expect(watcher.size()).toBe(0);
    await clock.advance(FORGE_WATCH.open * 2);
    expect(calls.length).toBe(1);
  });

  test("a new watch within 30 s cancels the stop and keeps the revision", async () => {
    const { clock, calls, watcher } = setup(() => OPEN);
    watcher.watch(KEY, "c1");
    await flush();
    watcher.unwatch(KEY, "c1");
    await clock.advance(10_000);
    expect(watcher.watch(KEY, "c2")).toBe(1);
    await clock.advance(FORGE_WATCH.stopDelay * 2);
    expect(watcher.size()).toBe(1);
    expect(watcher.stateOf(KEY)).toBe(ForgeWatchState.Scheduled);
    expect(calls.length).toBe(2);
  });

  test("another client keeps the watch alive", async () => {
    const { clock, watcher } = setup(() => OPEN);
    watcher.watch(KEY, "c1");
    watcher.watch(KEY, "c2");
    await flush();
    watcher.unwatch(KEY, "c1");
    await clock.advance(FORGE_WATCH.stopDelay * 2);
    expect(watcher.stateOf(KEY)).toBe(ForgeWatchState.Scheduled);
  });

  test("a client that is not renewed within the lease is dropped", async () => {
    const { clock, watcher } = setup(() => OPEN);
    watcher.watch(KEY, "c1");
    await flush();
    await clock.advance(FORGE_WATCH.lease - 1);
    expect(watcher.stateOf(KEY)).not.toBe(ForgeWatchState.Stopping);
    await clock.advance(1);
    expect(watcher.stateOf(KEY)).toBe(ForgeWatchState.Stopping);
    await clock.advance(FORGE_WATCH.stopDelay);
    expect(watcher.size()).toBe(0);
  });

  test("a renewal extends the lease", async () => {
    const { clock, watcher } = setup(() => OPEN);
    watcher.watch(KEY, "c1");
    await clock.advance(FORGE_WATCH.lease - 1000);
    watcher.watch(KEY, "c1");
    await clock.advance(FORGE_WATCH.lease - 1000);
    expect(watcher.stateOf(KEY)).not.toBe(ForgeWatchState.Stopping);
  });

  test("the same client twice is one read and one client", async () => {
    const { calls, watcher, clock } = setup(() => OPEN);
    watcher.watch(KEY, "c1");
    watcher.watch(KEY, "c1");
    await flush();
    expect(calls.length).toBe(1);
    watcher.unwatch(KEY, "c1");
    await clock.advance(FORGE_WATCH.stopDelay);
    expect(watcher.size()).toBe(0);
  });

  test("a watch on stale data reads now", async () => {
    const { clock, calls, watcher } = setup(() => OPEN);
    watcher.watch(KEY, "c1");
    await flush();
    watcher.watch(KEY, "c1");
    await flush();
    expect(calls.length).toBe(1);
    clock.t += FORGE_WATCH.open + 1;
    watcher.watch(KEY, "c1");
    await flush();
    expect(calls.length).toBe(2);
  });
});

describe("limits", () => {
  test("at most 3 reads run at once", async () => {
    const gates: Array<() => void> = [];
    let running = 0;
    let peak = 0;
    const { watcher, calls } = setup(() => new Promise<IForgeWatchRead>(resolve => {
      running++;
      peak = Math.max(peak, running);
      gates.push(() => { running--; resolve(OPEN); });
    }));
    for (let n = 1; n <= 5; n++) watcher.watch({ ...KEY, number: n }, "c1");
    await flush();
    expect(calls.length).toBe(3);
    gates.shift()?.();
    await flush();
    expect(calls.length).toBe(4);
    while (gates.length > 0) { gates.shift()?.(); await flush(); }
    expect(calls.length).toBe(5);
    expect(peak).toBe(3);
  });
});

describe("dispose", () => {
  test("aborts the read in flight and stops all timers", async () => {
    let aborted = false;
    const { clock, watcher } = setup((_n, signal) => new Promise<IForgeWatchRead>(() => { signal.addEventListener("abort", () => { aborted = true; }); }));
    watcher.watch(KEY, "c1");
    await flush();
    watcher.dispose();
    expect(aborted).toBe(true);
    expect(watcher.size()).toBe(0);
    expect(clock.pending()).toBe(0);
    expect(watcher.watch(KEY, "c1")).toBe(0);
  });

  test("the stop aborts a read in flight and publishes nothing", async () => {
    let release: (v: IForgeWatchRead) => void = () => {};
    let signalSeen: AbortSignal | null = null;
    const { clock, watcher, published } = setup((_n, signal) => { signalSeen = signal; return new Promise<IForgeWatchRead>(r => { release = r; }); });
    watcher.watch(KEY, "c1");
    await flush();
    watcher.unwatch(KEY, "c1");
    await clock.advance(FORGE_WATCH.stopDelay);
    expect((signalSeen as AbortSignal | null)?.aborted).toBe(true);
    release(OPEN);
    await flush();
    expect(published).toEqual([]);
    expect(clock.pending()).toBe(0);
  });
});
