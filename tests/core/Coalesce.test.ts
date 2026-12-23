import { expect, test } from "bun:test";

import { Coalescer } from "@agent-harness/core/Coalesce";

const gate = () => {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((done) => { open = done; });
  return { opened, open };
};

test("concurrent identical requests share one load", async () => {
  const cache = new Coalescer<number>(1_000);
  const g = gate(); let loads = 0;
  const load = async () => { loads += 1; await g.opened; return 7; };
  const all = Promise.all([cache.get("k", load), cache.get("k", load), cache.get("k", load)]);
  g.open();
  expect(await all).toEqual([7, 7, 7]);
  expect(loads).toBe(1);
});

test.each([
  ["inside the TTL", 999, 1],
  ["after the TTL", 1_000, 2],
])("a kept result is served %s", async (_name, later, expectedLoads) => {
  let clock = 0; let loads = 0;
  const cache = new Coalescer<number>(1_000, () => clock);
  const load = async () => ++loads;
  await cache.get("k", load);
  clock = later;
  await cache.get("k", load);
  expect(loads).toBe(expectedLoads);
});

test("different keys load separately", async () => {
  const cache = new Coalescer<string>(1_000); let loads = 0;
  await Promise.all([cache.get("a", async () => `${++loads}`), cache.get("b", async () => `${++loads}`)]);
  expect(loads).toBe(2);
});

test("a failed load is not kept", async () => {
  const cache = new Coalescer<number>(1_000); let loads = 0;
  await expect(cache.get("k", async () => { loads += 1; throw new Error("x"); })).rejects.toThrow("x");
  expect(await cache.get("k", async () => ++loads)).toBe(2);
});

test("invalidate drops the kept result by prefix only", async () => {
  const cache = new Coalescer<number>(1_000); let loads = 0;
  await cache.get("p1:a", async () => ++loads); await cache.get("p2:a", async () => ++loads);
  cache.invalidate("p1:");
  await cache.get("p1:a", async () => ++loads); await cache.get("p2:a", async () => ++loads);
  expect(loads).toBe(3);
});

test("a load that started before an invalidate does not hide the next read", async () => {
  const cache = new Coalescer<number>(1_000); const g = gate(); let loads = 0;
  const first = cache.get("k", async () => { loads += 1; await g.opened; return 1; });
  cache.invalidate();
  const second = await cache.get("k", async () => { loads += 1; return 2; });
  g.open();
  expect([await first, second, loads]).toEqual([1, 2, 2]);
});
