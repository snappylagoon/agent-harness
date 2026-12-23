import { afterEach, expect, test } from "bun:test";

import { recentSlowSyncCalls, resetSyncCallsForTests, runningSyncCall, syncCall } from "@agent-harness/core/SyncCalls";

afterEach(resetSyncCallsForTests);

test("the running call is visible inside and cleared after, also when it throws", () => {
  let inside: string | undefined;
  expect(() => syncCall("a", () => { inside = runningSyncCall()?.label; throw new Error("x"); })).toThrow("x");
  expect(inside).toBe("a");
  expect(runningSyncCall()).toBeUndefined();
});

test("a nested call restores the outer label", () => {
  syncCall("outer", () => {
    syncCall("inner", () => undefined);
    expect(runningSyncCall()?.label).toBe("outer");
  });
});

test("only slow calls are kept, and only inside the window", () => {
  syncCall("fast", () => undefined);
  syncCall("slow", () => { const until = performance.now() + 120; while (performance.now() < until) { } });
  expect(recentSlowSyncCalls(1_000).map((row) => row.label)).toEqual(["slow"]);
  expect(recentSlowSyncCalls(-1)).toEqual([]);
});
