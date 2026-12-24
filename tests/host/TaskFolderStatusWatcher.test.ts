import { describe, expect, test } from "bun:test";

import { GitPriority } from "@agent-harness/plugin-projects";
import type { GitRunner, IGitOptions } from "@agent-harness/plugin-projects";
import { RefreshReason, TaskFolderStatusWatcher } from "../../packages/host/src/taskfolders/TaskFolderStatusWatcher";
import type { IClock, IStatusChange } from "../../packages/host/src/taskfolders/TaskFolderStatusWatcher";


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
  tick(ms: number): void { this.time += ms; }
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

function setup(over: { dirty?: () => string; statusError?: () => Error | null; gapBaseMs?: number; backoffBaseMs?: number } = {}) {
  const clock = new FakeClock();
  const closed: string[] = [];
  const watched: string[] = [];
  const listeners = new Map<string, (file?: string | null) => void>();
  let reads = 0;
  let dirty = "";
  let runMs = 0;
  const git: GitRunner = (args) => {
    if (args[0] === "rev-parse") return "h1";
    if (args[0] === "symbolic-ref") return "task/x";
    if (args.includes("status")) {
      reads++;
      clock.tick(runMs);
      const error = over.statusError?.() ?? null;
      if (error !== null) throw error;
      return over.dirty?.() ?? dirty;
    }
    throw new Error("no base");
  };
  const watcher = new TaskFolderStatusWatcher({
    git, clock, gapBaseMs: over.gapBaseMs ?? 0, backoffBaseMs: over.backoffBaseMs ?? 1_000,
    watch: (dir, listener) => {
      watched.push(dir);
      listeners.set(dir, listener);
      return () => void closed.push(dir);
    },
  });
  const changes: IStatusChange[] = [];
  watcher.onChange((change) => void changes.push(change));
  const api = { name: "api", path: "/repo/api", gitDir: "/repo/api/.git" };
  watcher.track("p", "t", [api]);
  return {
    watcher, clock, closed, watched, listeners, changes, api,
    setDirty: (value: string) => void (dirty = value),
    setRunMs: (value: number) => void (runMs = value),
    reads: () => reads,
    fire: (file?: string) => listeners.get("/repo/api/.git")?.(file),
  };
}

describe("TaskFolderStatusWatcher", () => {
  test("every git read of a poll is Background", async () => {
    const seen: unknown[] = [];
    const git = (args: readonly string[], _cwd?: string, options?: IGitOptions & { priority?: GitPriority }): string => {
      seen.push(options?.priority);
      if (args[0] === "rev-parse") return "h1";
      if (args[0] === "symbolic-ref") return "task/x";
      return "";
    };
    const watcher = new TaskFolderStatusWatcher({ git, watch: () => () => undefined });
    watcher.track("p", "t", [{ name: "api", path: "/repo/api", gitDir: "/repo/api/.git" }]);
    await watcher.refresh("p", "t", RefreshReason.Manual);
    expect(seen.length).toBeGreaterThan(0);
    expect(new Set(seen)).toEqual(new Set([GitPriority.Background]));
    watcher.dispose();
  });

  test("watches the git directory, not HEAD", () => {
    const { listeners } = setup();
    expect([...listeners.keys()]).toEqual(["/repo/api/.git"]);
  });

  test("a change gives one event with the new status", async () => {
    const t = setup();
    await t.watcher.refresh("p", "t", RefreshReason.Manual);
    t.setDirty(" M a\0");
    t.fire();
    await t.clock.advance(125);
    expect(t.changes.map((change) => [change.reason, change.status.repos[0]?.dirtyCount])).toEqual([
      [RefreshReason.Manual, 0],
      [RefreshReason.Watcher, 1],
    ]);
    expect(t.watcher.snapshot("p", "t")?.repos[0]?.dirtyCount).toBe(1);
  });

  test("the debounce is 125 ms", async () => {
    const t = setup();
    await t.watcher.refresh("p", "t", RefreshReason.Manual);
    const before = t.reads();
    t.fire();
    await t.clock.advance(124);
    expect(t.reads()).toBe(before);
    await t.clock.advance(1);
    expect(t.reads() - before).toBe(1);
  });

  test("a burst of watcher events gives one refresh", async () => {
    const t = setup();
    await t.watcher.refresh("p", "t", RefreshReason.Manual);
    const before = t.reads();
    for (let at = 0; at < 5; at++) {
      t.fire();
      await t.clock.advance(30);
    }
    await t.clock.advance(125);
    expect(t.reads() - before).toBe(1);
  });

  test("two task folders on one repo share one watch and one read per burst", async () => {
    const t = setup();
    t.watcher.track("p", "u", [t.api]);
    expect(t.watched).toEqual(["/repo/api/.git"]);
    await t.watcher.refresh("p", "t", RefreshReason.Manual);
    await t.watcher.refresh("p", "u", RefreshReason.Manual);
    const before = t.reads();
    t.setDirty(" M a\0");
    t.fire();
    await t.clock.advance(125);
    expect(t.reads() - before).toBe(1);
    expect(t.watcher.snapshot("p", "u")?.repos[0]?.dirtyCount).toBe(1);
  });

  test("the watch closes only when the last task folder leaves", () => {
    const t = setup();
    t.watcher.track("p", "u", [t.api]);
    t.watcher.untrack("p", "t");
    expect(t.closed).toEqual([]);
    t.watcher.untrack("p", "u");
    expect(t.closed).toEqual(["/repo/api/.git"]);
  });

  const files: readonly (readonly [string, boolean])[] = [
    ["index.lock", false], ["FETCH_HEAD", false], ["logs/HEAD", false], ["objects/ab/cdef", false], ["refs/heads/x.lock", false],
    ["HEAD", true], ["index", true], ["refs/heads/x", true], ["packed-refs", true], ["config", true], ["MERGE_HEAD", true],
  ];
  for (const [file, relevant] of files) {
    test(`the file ${file} ${relevant ? "triggers" : "does not trigger"} a refresh`, async () => {
      const t = setup();
      await t.watcher.refresh("p", "t", RefreshReason.Manual);
      const before = t.reads();
      t.fire(file);
      await t.clock.advance(125);
      expect(t.reads() - before).toBe(relevant ? 1 : 0);
    });
  }

  test("a minimum gap that grows with the last run, capped at 5 minutes", async () => {
    for (const [runMs, gap] of [[1_000, 2_000], [200_000, 300_000]] as const) {
      const t = setup();
      t.setRunMs(runMs);
      await t.watcher.refresh("p", "t", RefreshReason.Manual);
      t.setRunMs(0);
      const before = t.reads();
      t.fire();
      await t.clock.advance(gap - 1);
      expect(t.reads()).toBe(before);
      await t.clock.advance(1);
      expect(t.reads() - before).toBe(1);
    }
  });

  test("unchanged watcher refreshes back off exponentially", async () => {
    const t = setup();
    await t.watcher.refresh("p", "t", RefreshReason.Manual);
    const waits: number[] = [];
    for (let round = 0; round < 3; round++) {
      const before = t.reads();
      t.fire();
      let waited = 0;
      while (t.reads() === before && waited < 10_000) {
        await t.clock.advance(25);
        waited += 25;
      }
      waits.push(waited);
    }
    expect(waits).toEqual([125, 1_000, 2_000]);
  });

  const resets: readonly RefreshReason[] = [RefreshReason.Focus, RefreshReason.TurnEnd, RefreshReason.OwnWrite, RefreshReason.Manual];
  for (const reason of resets) {
    test(`a ${reason} refresh resets the backoff`, async () => {
      const t = setup();
      await t.watcher.refresh("p", "t", RefreshReason.Manual);
      t.fire();
      await t.clock.advance(125);
      await t.watcher.refresh("p", "t", reason);
      const before = t.reads();
      t.fire();
      await t.clock.advance(125);
      expect(t.reads() - before).toBe(1);
    });
  }

  test("a changed result resets the backoff", async () => {
    const t = setup();
    await t.watcher.refresh("p", "t", RefreshReason.Manual);
    t.fire();
    await t.clock.advance(125);
    t.setDirty(" M a\0");
    t.fire();
    await t.clock.advance(1_000);
    const before = t.reads();
    t.fire();
    await t.clock.advance(125);
    expect(t.reads() - before).toBe(1);
  });

  test("a hidden task folder is not refreshed by the watcher until it is shown", async () => {
    const t = setup();
    await t.watcher.refresh("p", "t", RefreshReason.Manual);
    const before = t.reads();
    t.setDirty(" M a\0");
    t.watcher.setVisible("p", "t", false);
    t.fire();
    await t.clock.advance(2_000);
    expect(t.reads()).toBe(before);
    t.watcher.setVisible("p", "t", true);
    await t.clock.advance(0);
    expect(t.reads() - before).toBe(1);
    expect(t.changes.at(-1)?.reason).toBe(RefreshReason.Focus);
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
    t.fire();
    await t.clock.advance(200);
    t.fire();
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
