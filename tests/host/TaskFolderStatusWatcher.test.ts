import { describe, expect, test } from "bun:test";

import type { GitRunner } from "@agent-harness/plugin-projects";
import { RefreshReason, TaskFolderStatusWatcher } from "../../packages/host/src/taskfolders/TaskFolderStatusWatcher";
import type { IClock, IStatusChange } from "../../packages/host/src/taskfolders/TaskFolderStatusWatcher";

// The watcher with a fake clock, a fake directory watch and a fake git.

class FakeClock implements IClock {
  private time = 0;
  private nextId = 1;
  private readonly timers = new Map<number, { at: number; run: () => void }>();
  now(): number { return this.time; }
  setTimer(run: () => void, ms: number): unknown {
    const id = this.nextId++;
    this.timers.set(id, { at: this.time + ms, run });
    return id;
  }
  clearTimer(handle: unknown): void { this.timers.delete(handle as number); }
  /** Moves time forward and runs due timers in order; lets pending promises settle after each. */
  async advance(ms: number): Promise<void> {
    await settle();
    const end = this.time + ms;
    for (;;) {
      const due = [...this.timers.entries()].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (due === undefined) break;
      this.timers.delete(due[0]);
      this.time = due[1].at;
      due[1].run();
      await settle();
    }
    this.time = end;
  }
}

const settle = async (): Promise<void> => {
  for (let at = 0; at < 100; at++) await Promise.resolve();
};

function setup(over: { dirty?: () => string; statusError?: () => Error | null } = {}) {
  const clock = new FakeClock();
  const closed: string[] = [];
  const listeners = new Map<string, () => void>();
  let reads = 0;
  let dirty = "";
  const git: GitRunner = (args) => {
    if (args[0] === "rev-parse") return "h1";
    if (args[0] === "symbolic-ref") return "task/x";
    if (args.includes("status")) {
      reads++;
      const error = over.statusError?.() ?? null;
      if (error !== null) throw error;
      return over.dirty?.() ?? dirty;
    }
    throw new Error("no base");
  };
  const watcher = new TaskFolderStatusWatcher({
    git, clock, debounceMs: 100,
    watch: (dir, listener) => {
      listeners.set(dir, listener);
      return () => void closed.push(dir);
    },
  });
  const changes: IStatusChange[] = [];
  watcher.onChange((change) => void changes.push(change));
  watcher.track("p", "t", [{ name: "api", path: "/repo/api", gitDir: "/repo/api/.git" }]);
  return { watcher, clock, closed, listeners, changes, setDirty: (value: string) => void (dirty = value), reads: () => reads };
}

describe("TaskFolderStatusWatcher", () => {
  test("watches the git directory, not HEAD", () => {
    const { listeners } = setup();
    expect([...listeners.keys()]).toEqual(["/repo/api/.git"]);
  });

  test("a change gives one event with the new status", async () => {
    const t = setup();
    await t.watcher.refresh("p", "t", RefreshReason.Manual);
    t.setDirty(" M a\0");
    t.listeners.get("/repo/api/.git")?.();
    await t.clock.advance(100);
    expect(t.changes.map((change) => [change.reason, change.status.repos[0]?.dirtyCount])).toEqual([
      [RefreshReason.Manual, 0],
      [RefreshReason.Watcher, 1],
    ]);
    expect(t.watcher.snapshot("p", "t")?.repos[0]?.dirtyCount).toBe(1);
  });

  test("a burst of watcher events gives one refresh", async () => {
    const t = setup();
    await t.watcher.refresh("p", "t", RefreshReason.Manual);
    const before = t.reads();
    for (let at = 0; at < 5; at++) {
      t.listeners.get("/repo/api/.git")?.();
      await t.clock.advance(30);
    }
    await t.clock.advance(100);
    expect(t.reads() - before).toBe(1);
  });

  test("an unchanged refresh gives no event", async () => {
    const t = setup();
    await t.watcher.refresh("p", "t", RefreshReason.Manual);
    await t.watcher.refresh("p", "t", RefreshReason.Focus);
    await t.watcher.refresh("p", "t", RefreshReason.TurnEnd);
    expect(t.changes).toHaveLength(1);
  });

  test("own write: events in the window are swallowed, then one refresh and one event", async () => {
    const t = setup();
    await t.watcher.refresh("p", "t", RefreshReason.Manual);
    const before = t.reads();
    t.watcher.suppress("p", "t");
    t.setDirty(" M a\0");
    t.listeners.get("/repo/api/.git")?.();
    await t.clock.advance(200);
    t.listeners.get("/repo/api/.git")?.();
    await t.clock.advance(250);
    expect(t.reads()).toBe(before);
    await t.clock.advance(100);
    expect(t.reads() - before).toBe(1);
    expect(t.changes.map((change) => change.reason)).toEqual([RefreshReason.Manual, RefreshReason.OwnWrite]);
  });

  test("a busy index keeps the cached value and the watcher stays quiet", async () => {
    let error: Error | null = null;
    const t = setup({ statusError: () => error });
    await t.watcher.refresh("p", "t", RefreshReason.Manual);
    error = new Error("Unable to create index.lock");
    const pending = t.watcher.refresh("p", "t", RefreshReason.Focus);
    await t.clock.advance(400);
    const status = await pending;
    expect(status?.freshness).toBe("cached");
    expect(t.changes).toHaveLength(1);
  });

  test("untrack and dispose close the watchers", () => {
    const t = setup();
    t.watcher.untrack("p", "t");
    expect(t.closed).toEqual(["/repo/api/.git"]);
    t.watcher.track("p", "u", [{ name: "api", path: "/r", gitDir: "/r/.git", commonDir: "/c/.git" }]);
    t.watcher.dispose();
    expect(t.closed.slice(1).sort()).toEqual(["/c/.git", "/r/.git"]);
  });
});
