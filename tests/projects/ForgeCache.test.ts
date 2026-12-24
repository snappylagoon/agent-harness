import { describe, expect, test } from "bun:test";

import { ProviderId } from "@agent-harness/core";
import { ForgeError, ForgeErrorCode } from "@agent-harness/plugin-projects/ForgeAdapter";
import { FORGE_BREAKER_MS, ForgeCache, ForgeTtl, KeyKind, forgeKey, ttlFor } from "@agent-harness/plugin-projects/ForgeCache";
import { GitPriority } from "@agent-harness/plugin-projects/GitScheduler";

const SIGNAL = new AbortController().signal;

function setup(options: { entryCap?: number; byteCap?: number } = {}) {
  const clock = { t: 1_000_000 };
  const published: string[] = [];
  const cache = new ForgeCache({ now: () => clock.t, publish: (p) => published.push(p), ...options });
  return { clock, published, cache };
}

function counter<T>(values: T[]) {
  let calls = 0;
  const fetcher = async (): Promise<T> => values[Math.min(calls++, values.length - 1)] as T;
  return { fetcher, calls: () => calls };
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const key = (id: string) => forgeKey(ProviderId.Github, "github.com", "o/r", KeyKind.PrDetail, id);
const read = (cache: ForgeCache, k: string, fetcher: () => Promise<unknown>, extra: { force?: boolean; priority?: GitPriority; signal?: AbortSignal } = {}) =>
  cache.read(k, fetcher, { priority: GitPriority.Normal, ttlMs: ForgeTtl.detail, ...extra });
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("ForgeCache reads", () => {
  test("a fresh hit does not fetch again", async () => {
    const { cache, clock } = setup();
    const c = counter([1, 2]);
    expect((await read(cache, key("1"), c.fetcher)).value).toBe(1);
    clock.t += ForgeTtl.detail - 1;
    const hit = await read(cache, key("1"), c.fetcher);
    expect(hit).toMatchObject({ value: 1, stale: false });
    expect(c.calls()).toBe(1);
    expect(cache.stats()).toMatchObject({ hits: 1, misses: 1 });
  });

  test("a stale read returns the old value and starts one refresh that a second stale read shares", async () => {
    const { cache, clock } = setup();
    const gate = deferred<number>();
    let calls = 0;
    const fetcher = async () => (calls++ === 0 ? 1 : gate.promise);
    await read(cache, key("1"), fetcher);
    clock.t += ForgeTtl.detail + 1;
    const a = await read(cache, key("1"), fetcher);
    const b = await read(cache, key("1"), fetcher);
    expect(a).toMatchObject({ value: 1, stale: true });
    expect(b.stale).toBe(true);
    expect(calls).toBe(2);
    gate.resolve(2);
    await tick();
    expect(await read(cache, key("1"), fetcher)).toMatchObject({ value: 2, stale: false });
    expect(calls).toBe(2);
  });

  test("equal keys share one in-flight call", async () => {
    const { cache } = setup();
    const gate = deferred<number>();
    let calls = 0;
    const fetcher = () => {
      calls++;
      return gate.promise;
    };
    const both = Promise.all([read(cache, key("1"), fetcher), read(cache, key("1"), fetcher)]);
    gate.resolve(7);
    const [a, b] = await both;
    expect([a.value, b.value, calls]).toEqual([7, 7, 1]);
  });

  test("a forced read supersedes an older in-flight read and the late older answer does not overwrite", async () => {
    const { cache } = setup();
    const older = deferred<string>();
    const newer = deferred<string>();
    const first = read(cache, key("1"), () => older.promise);
    const forced = read(cache, key("1"), () => newer.promise, { force: true });
    newer.resolve("new");
    expect((await forced).value).toBe("new");
    older.resolve("old");
    expect((await first).value).toBe("old");
    const c = counter(["never"]);
    expect((await read(cache, key("1"), c.fetcher)).value).toBe("new");
    expect(c.calls()).toBe(0);
  });

  test("a failure is cached for 5 s with the same error, then retried", async () => {
    const { cache, clock } = setup();
    const boom = new ForgeError(ForgeErrorCode.CliFailed, "boom");
    let calls = 0;
    const fetcher = async () => {
      if (calls++ === 0) throw boom;
      return "ok";
    };
    await expect(read(cache, key("1"), fetcher)).rejects.toBe(boom);
    clock.t += ForgeTtl.failure - 1;
    await expect(read(cache, key("1"), fetcher)).rejects.toBe(boom);
    expect(calls).toBe(1);
    clock.t += 2;
    expect((await read(cache, key("1"), fetcher)).value).toBe("ok");
    expect(calls).toBe(2);
  });

  test("one waiter leaving does not cancel a shared fetch; the last one leaving does", async () => {
    const { cache } = setup();
    let seen: AbortSignal | undefined;
    const gate = deferred<number>();
    const fetcher = (s?: AbortSignal) => {
      seen = s;
      return gate.promise;
    };
    const wrap = (k: string, extra: { signal?: AbortSignal }) => cache.read(k, (s) => fetcher(s), { priority: GitPriority.Normal, ttlMs: 1000, ...extra });
    const c1 = new AbortController();
    const c2 = new AbortController();
    const p1 = wrap(key("1"), { signal: c1.signal });
    const p2 = wrap(key("1"), { signal: c2.signal });
    c1.abort(new Error("gone1"));
    await expect(p1).rejects.toThrow("gone1");
    expect(seen?.aborted).toBe(false);
    c2.abort(new Error("gone2"));
    await expect(p2).rejects.toThrow("gone2");
    expect(seen?.aborted).toBe(true);
  });
});

describe("ForgeCache rate gate", () => {
  const closedAt = (cache: ForgeCache, clock: { t: number }) => cache.noteRateLimit({ remaining: 5, limit: 100, resetAt: clock.t + 60_000 });
  const cases: Array<[string, GitPriority, boolean]> = [
    ["background", GitPriority.Background, false],
    ["normal", GitPriority.Normal, false],
    ["interactive", GitPriority.Interactive, true],
  ];

  test.each(cases)("a miss at %s priority runs: %p", async (_n, priority, runs) => {
    const { cache, clock } = setup();
    closedAt(cache, clock);
    const c = counter(["v"]);
    const result = read(cache, key("1"), c.fetcher, { priority });
    if (runs) expect((await result).value).toBe("v");
    else await expect(result).rejects.toMatchObject({ code: ForgeErrorCode.RateLimited });
    expect(c.calls()).toBe(runs ? 1 : 0);
  });

  test("a stale read serves the old value without a refresh while the gate is closed, and refreshes after the reset", async () => {
    const { cache, clock } = setup();
    const c = counter([1, 2]);
    await read(cache, key("1"), c.fetcher);
    clock.t += ForgeTtl.detail + 1;
    closedAt(cache, clock);
    expect((await read(cache, key("1"), c.fetcher)).stale).toBe(true);
    expect(c.calls()).toBe(1);
    clock.t += 60_000;
    await read(cache, key("1"), c.fetcher);
    await tick();
    expect(c.calls()).toBe(2);
  });

  test("above 10 percent left the gate stays open", async () => {
    const { cache, clock } = setup();
    cache.noteRateLimit({ remaining: 50, limit: 100, resetAt: clock.t + 1000 });
    expect(cache.gateClosed()).toBe(false);
  });
});

describe("ForgeCache auth breaker", () => {
  const auth = () => new ForgeError(ForgeErrorCode.AuthRequired, "login");

  async function trip(cache: ForgeCache) {
    for (let i = 0; i < 3; i++) await read(cache, key(`fail${String(i)}`), async () => Promise.reject(auth()), { priority: GitPriority.Interactive }).catch(() => undefined);
  }

  test("three auth failures open it: non-interactive reads fail fast, interactive reads run", async () => {
    const { cache } = setup();
    await trip(cache);
    expect(cache.breakerOpen(key("x"))).toBe(true);
    const c = counter(["v"]);
    await expect(read(cache, key("other"), c.fetcher)).rejects.toMatchObject({ code: ForgeErrorCode.AuthRequired });
    expect(c.calls()).toBe(0);
    expect((await read(cache, key("other"), c.fetcher, { priority: GitPriority.Interactive })).value).toBe("v");
  });

  test("a success closes it", async () => {
    const { cache } = setup();
    await trip(cache);
    await read(cache, key("ok"), async () => "v", { priority: GitPriority.Interactive });
    expect(cache.breakerOpen(key("x"))).toBe(false);
  });

  test("it closes after 60 s", async () => {
    const { cache, clock } = setup();
    await trip(cache);
    clock.t += FORGE_BREAKER_MS + 1;
    expect(cache.breakerOpen(key("x"))).toBe(false);
    expect((await read(cache, key("later"), async () => "v")).value).toBe("v");
  });

  test("two failures do not open it", async () => {
    const { cache } = setup();
    for (let i = 0; i < 2; i++) await read(cache, key(`f${String(i)}`), async () => Promise.reject(auth())).catch(() => undefined);
    expect(cache.breakerOpen(key("x"))).toBe(false);
  });
});

describe("ForgeCache bounds and invalidation", () => {
  test("the entry cap evicts the least recently used key", async () => {
    const { cache } = setup({ entryCap: 2 });
    await read(cache, key("1"), async () => 1);
    await read(cache, key("2"), async () => 2);
    await read(cache, key("1"), async () => 9);
    await read(cache, key("3"), async () => 3);
    expect((await read(cache, key("1"), async () => "no")).value).toBe(1);
    const c = counter(["fresh"]);
    expect((await read(cache, key("2"), c.fetcher)).value).toBe("fresh");
    expect(cache.stats().entries).toBe(2);
  });

  test("the byte cap evicts old entries", async () => {
    const { cache } = setup({ byteCap: 100 });
    await read(cache, key("1"), async () => "a".repeat(60));
    await read(cache, key("2"), async () => "b".repeat(60));
    expect(cache.stats().entries).toBe(1);
    expect(cache.stats().bytes).toBeLessThanOrEqual(100);
  });

  test("invalidate drops the keys of a prefix and publishes it", async () => {
    const { cache, published } = setup();
    await read(cache, key("1"), async () => 1);
    await read(cache, forgeKey(ProviderId.Github, "github.com", "o/r", KeyKind.IssueList, "q"), async () => 2);
    const prefix = forgeKey(ProviderId.Github, "github.com", "o/r", KeyKind.PrDetail, "").slice(0, -"detail|".length);
    cache.invalidate(prefix);
    expect(published).toEqual([prefix]);
    expect(cache.stats().entries).toBe(1);
  });

  test("an answer that arrives after an invalidate is not stored", async () => {
    const { cache } = setup();
    const late = deferred<number>();
    const pending = read(cache, key("1"), () => late.promise);
    cache.invalidate("github|github.com|o/r|");
    late.resolve(1);
    await pending;
    expect(cache.stats().entries).toBe(0);
  });
});

describe("ttlFor", () => {
  const cases: Array<[string, unknown, number]> = [
    ["open pr", { pr: { state: "OPEN" } }, 30_000],
    ["merged pr", { pr: { state: "MERGED" } }, ForgeTtl.closedOrMerged],
    ["closed issue", { state: "closed" }, ForgeTtl.closedOrMerged],
    ["unavailable value", { status: "unavailable" }, ForgeTtl.failure],
    ["plain value", 3, 30_000],
  ];
  test.each(cases)("%s", (_n, value, ttl) => {
    expect(ttlFor(value, 30_000)).toBe(ttl);
  });
});
