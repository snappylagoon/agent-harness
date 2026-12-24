import { afterEach, beforeEach, expect, test } from "bun:test";

import { CounterName, readCounters, registerCounter, resetCountersForTests } from "@agent-harness/core/Counters";

// Other modules register counters at load time; each test starts from an empty set.
beforeEach(resetCountersForTests);
afterEach(resetCountersForTests);

test("a registered counter is read by name", () => {
  registerCounter(CounterName.FeedChannels, () => 3);
  expect(readCounters()).toEqual({ [CounterName.FeedChannels]: 3 });
});

test("two getters under one name are summed", () => {
  registerCounter(CounterName.GitQueueDepth, () => 1);
  registerCounter(CounterName.GitQueueDepth, () => 2);
  expect(readCounters()[CounterName.GitQueueDepth]).toBe(3);
});

test("unregister removes the counter", () => {
  const off = registerCounter(CounterName.BusSubscribers, () => 1);
  off();
  expect(readCounters()).toEqual({});
});

test("a getter that throws is skipped and the others are still read", () => {
  registerCounter("bad", () => {
    throw new Error("boom");
  });
  registerCounter(CounterName.FeedBufferedLines, () => 5);
  expect(readCounters()).toEqual({ [CounterName.FeedBufferedLines]: 5 });
});
