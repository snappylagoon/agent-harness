import { describe, expect, test } from "bun:test";

import { AsyncLock, TimedOut, deferred, withTimeout } from "@agent-harness/core/Async";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("AsyncLock", () => {
  test("runs one at a time, in the order asked, and survives a failure", async () => {
    const lock = new AsyncLock();
    const seen: string[] = [];
    const work = (name: string, ms: number, fail = false) => async (): Promise<string> => {
      seen.push(`${name}+`);
      await sleep(ms);
      seen.push(`${name}-`);
      if (fail) throw new Error(name);
      return name;
    };
    const results = await Promise.allSettled([lock.run(work("a", 20, true)), lock.run(work("b", 1))]);
    expect(seen).toEqual(["a+", "a-", "b+", "b-"]);
    expect(results.map((one) => one.status)).toEqual(["rejected", "fulfilled"]);
  });
});

test("deferred settles from outside", async () => {
  const wait = deferred<number>();
  wait.resolve(7);
  expect(await wait.promise).toBe(7);
});

describe("withTimeout", () => {
  test("gives the result, and aborts nothing, when the work is in time", async () => {
    let aborted = false;
    expect(await withTimeout(1, (signal) => { signal.addEventListener("abort", () => (aborted = true)); return Promise.resolve("ok"); })).toBe("ok");
    expect(aborted).toBe(false);
  });

  test.each([
    ["the default error", undefined, TimedOut],
    ["the caller's error", () => new RangeError("slow"), RangeError],
  ])("past the deadline it rejects with %s and aborts the signal", async (_name, onTimeout, type) => {
    let aborted = false;
    const late = withTimeout(0.01, (signal) => { signal.addEventListener("abort", () => (aborted = true)); return sleep(100); }, onTimeout);
    await expect(late).rejects.toBeInstanceOf(type);
    expect(aborted).toBe(true);
  });
});
