import { describe, expect, test } from "bun:test";

import { KeyedLock } from "@agent-harness/plugin-projects";

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((ok, no) => ((resolve = ok), (reject = no)));
  return { promise, resolve, reject };
}
const tick = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe("KeyedLock", () => {
  test("tasks of one key run in call order, the second starts after the first ends", async () => {
    const lock = new KeyedLock();
    const log: string[] = [];
    const gate = deferred();
    const first = lock.run("k", async () => (log.push("1 start"), await gate.promise, log.push("1 end")));
    const second = lock.run("k", async () => void log.push("2 start"));
    await tick();
    expect(log).toEqual(["1 start"]);
    expect(lock.has("k")).toBe(true);
    gate.resolve();
    await Promise.all([first, second]);
    expect(log).toEqual(["1 start", "1 end", "2 start"]);
  });

  test("tasks of different keys overlap", async () => {
    const lock = new KeyedLock();
    const gate = deferred();
    const started: string[] = [];
    const a = lock.run("a", async () => (started.push("a"), await gate.promise));
    const b = lock.run("b", async () => (started.push("b"), await gate.promise));
    await tick();
    expect(started).toEqual(["a", "b"]);
    gate.resolve();
    await Promise.all([a, b]);
  });

  test("a throwing task releases the lock; the next task runs and the error stays with its caller", async () => {
    const lock = new KeyedLock();
    const gate = deferred();
    const failing = lock.run("k", async () => (await gate.promise, Promise.reject(new Error("boom"))));
    const next = lock.run("k", async () => "ok");
    gate.resolve();
    await expect(failing).rejects.toThrow("boom");
    expect(await next).toBe("ok");
  });

  test("the map is empty after all tasks settle, also after a failure", async () => {
    const lock = new KeyedLock();
    await lock.run("a", async () => 1);
    await lock.run("b", async () => Promise.reject(new Error("x"))).catch(() => undefined);
    const gate = deferred();
    const one = lock.run("c", async () => await gate.promise);
    const two = lock.run("c", async () => undefined);
    expect(lock.size).toBe(1);
    gate.resolve();
    await Promise.all([one, two]);
    expect(lock.size).toBe(0);
    expect(lock.has("c")).toBe(false);
  });
});
