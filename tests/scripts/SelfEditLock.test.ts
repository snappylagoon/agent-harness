import { describe, expect, test } from "bun:test";

import type { LockDeps } from "../../scripts/Golden";
import { PromotionBusyError, withPromotionLock } from "../../scripts/selfedit/Lock";

/** A fake disk: one map of files, a set of live pids. */
function fake(files: Record<string, string> = {}, live: number[] = []): { deps: LockDeps; files: Record<string, string> } {
  const deps: LockDeps = {
    mkdir: () => undefined,
    create: (path, text) => {
      if (path in files) throw new Error("EEXIST");
      files[path] = text;
    },
    read: (path) => {
      if (!(path in files)) throw new Error("ENOENT");
      return files[path] as string;
    },
    remove: (path) => void delete files[path],
    alive: (pid) => live.includes(pid),
    pid: 4242,
  };
  return { deps, files };
}

describe("withPromotionLock", () => {
  test("takes the lock for the call and releases it", async () => {
    const { deps, files } = fake();
    const seen = await withPromotionLock(() => ({ held: files["l"] }), "l", deps);
    expect(seen).toEqual({ held: "4242" });
    expect(files).toEqual({});
  });

  test("a second promotion is refused while a live process holds the lock, and the lock stays", async () => {
    const { deps, files } = fake({ l: "77" }, [77]);
    await expect(withPromotionLock(() => 1, "l", deps)).rejects.toBeInstanceOf(PromotionBusyError);
    expect(files).toEqual({ l: "77" });
  });

  test("a lock of a dead pid is taken over", async () => {
    const { deps } = fake({ l: "77" }, []);
    expect(await withPromotionLock(() => "ran", "l", deps)).toBe("ran");
  });

  test("the lock is released when the call throws", async () => {
    const { deps, files } = fake();
    await expect(withPromotionLock(() => Promise.reject(new Error("boom")), "l", deps)).rejects.toThrow("boom");
    expect(files).toEqual({});
  });
});
