import { describe, expect, test } from "bun:test";
import {
  AiSlots,
  AiTreeSlots,
  DEFAULT_MAX_CONCURRENT_STARTS,
  DEFAULT_MAX_LIVE_SUBAGENTS_PER_TREE,
  isTreeFull,
  maxConcurrentStarts,
  maxLiveSubagentsPerTree,
  raiseHostLimits,
  setMaxConcurrentStarts,
  setMaxLiveSubagentsPerTree,
  treeFullMessage,
} from "@agent-harness/agent";

function reserveOk(pool: AiTreeSlots, tree: string, limit: number) {
  const got = pool.reserve(tree, limit);
  if (isTreeFull(got)) {
    throw new Error("tree full");
  }
  return got;
}

describe("AiTreeSlots", () => {
  test("rejects at the limit and frees on release", () => {
    const pool = new AiTreeSlots();
    const a = reserveOk(pool, "t", 2);
    reserveOk(pool, "t", 2);
    expect(isTreeFull(pool.reserve("t", 2))).toBe(true);
    a.release();
    expect(isTreeFull(pool.reserve("t", 2))).toBe(false);
  });

  test("trees are independent", () => {
    const pool = new AiTreeSlots();
    reserveOk(pool, "a", 1);
    expect(isTreeFull(pool.reserve("a", 1))).toBe(true);
    expect(isTreeFull(pool.reserve("b", 1))).toBe(false);
  });

  test("a double release frees one slot only", () => {
    const pool = new AiTreeSlots();
    const a = reserveOk(pool, "t", 2);
    reserveOk(pool, "t", 2);
    a.release();
    a.release();
    expect(pool.running("t")).toBe(1);
  });

  test("the entry is deleted at zero live", () => {
    const pool = new AiTreeSlots();
    const a = reserveOk(pool, "t", 1);
    a.release();
    expect(pool.running("t")).toBe(0);
    expect((pool as unknown as { live: Map<string, number> }).live.size).toBe(0);
  });

  test("the full result and its message carry the count and the limit", () => {
    const pool = new AiTreeSlots();
    reserveOk(pool, "t", 3);
    reserveOk(pool, "t", 3);
    reserveOk(pool, "t", 3);
    const full = pool.reserve("t", 3);
    if (!isTreeFull(full)) {
      throw new Error("expected full");
    }
    expect({ treeId: full.treeId, running: full.running, limit: full.limit }).toEqual({ treeId: "t", running: 3, limit: 3 });
    expect(treeFullMessage(full)).toContain("3 of 3 are live");
  });
});

describe("launch semaphore", () => {
  test("waiters are granted in FIFO order", async () => {
    const slots = new AiSlots("starts");
    const order: number[] = [];
    const held: Array<Awaited<ReturnType<AiSlots["acquire"]>>> = [];
    const runs = [1, 2, 3, 4].map(async (n) => {
      const slot = await slots.acquire(2);
      order.push(n);
      held.push(slot);
      return slot;
    });
    await Promise.resolve();
    expect(order).toEqual([1, 2]);
    held[0]?.release();
    await Promise.resolve();
    held[1]?.release();
    await Promise.all(runs);
    expect(order).toEqual([1, 2, 3, 4]);
  });

  test("an abort while waiting drops the waiter and the next one still gets the slot", async () => {
    const slots = new AiSlots("starts");
    const first = await slots.acquire(1);
    const ctl = new AbortController();
    const dropped = slots.acquire(1, ctl.signal);
    const next = slots.acquire(1);
    ctl.abort();
    expect(await dropped).toBeNull();
    expect(slots.waiting).toBe(1);
    first?.release();
    expect(await next).not.toBeNull();
  });
});

describe("limits", () => {
  test("defaults", () => {
    expect([DEFAULT_MAX_LIVE_SUBAGENTS_PER_TREE, DEFAULT_MAX_CONCURRENT_STARTS]).toEqual([128, 8]);
  });

  test.each([
    [0, 128],
    [-1, 128],
    [2.5, 128],
    [undefined, 128],
    [5, 5],
  ])("a tree limit of %p becomes %p", (given, expected) => {
    setMaxLiveSubagentsPerTree(given);
    expect(maxLiveSubagentsPerTree()).toBe(expected);
    raiseHostLimits();
  });

  test("raiseHostLimits sets both and restores the defaults", () => {
    raiseHostLimits({ maxLiveSubagentsPerTree: 100, maxConcurrentStarts: 50 });
    expect([maxLiveSubagentsPerTree(), maxConcurrentStarts()]).toEqual([100, 50]);
    raiseHostLimits();
    expect([maxLiveSubagentsPerTree(), maxConcurrentStarts()]).toEqual([128, 8]);
    setMaxConcurrentStarts(3);
    expect(maxConcurrentStarts()).toBe(3);
    raiseHostLimits();
  });
});
