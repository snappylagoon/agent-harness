import { describe, expect, test } from "bun:test";

import {
  CordisFiberState,
  Context,
  IllegalPluginTransition,
  KernelEventKind,
  KernelPhase,
  KeyedQueue,
  PluginEventKind,
  PluginPhase,
  PluginStatus,
  PluginVia,
  WatchEventKind,
  WatchPhase,
  fiberStatus,
  kernelStep,
  pluginStart,
  pluginStatus,
  pluginStep,
  watchStep,
} from "@agent-harness/kernel";
import type { IPluginRow, PluginEvent, PluginRecord } from "@agent-harness/kernel";

const row = (enabled = true): IPluginRow => ({ id: "a", module: "cordis:a", enabled, options: {} }) as IPluginRow;

function recordIn(phase: PluginPhase): PluginRecord {
  const base = { row: row(phase !== PluginPhase.Disabled), via: PluginVia.Loader };
  return phase === PluginPhase.Failed || phase === PluginPhase.Lost ? { ...base, phase, error: "old" } : { ...base, phase };
}

const EVENTS: Record<PluginEventKind, PluginEvent> = {
  [PluginEventKind.Mounted]: { kind: PluginEventKind.Mounted },
  [PluginEventKind.MountFailed]: { kind: PluginEventKind.MountFailed, error: "bad" },
  [PluginEventKind.SwapStarted]: { kind: PluginEventKind.SwapStarted },
  [PluginEventKind.SwapSettled]: { kind: PluginEventKind.SwapSettled },
  [PluginEventKind.SwapLost]: { kind: PluginEventKind.SwapLost, error: "gone" },
  [PluginEventKind.Updated]: { kind: PluginEventKind.Updated, row: row(true) },
  [PluginEventKind.DrainStarted]: { kind: PluginEventKind.DrainStarted, row: row(false) },
  [PluginEventKind.DrainCancelled]: { kind: PluginEventKind.DrainCancelled, row: row(true) },
  [PluginEventKind.Unmount]: { kind: PluginEventKind.Unmount },
};

// every (phase, event) pair: the next phase, or "illegal"
const P = PluginPhase;
const E = PluginEventKind;
const TABLE: Record<PluginPhase, Record<PluginEventKind, PluginPhase | "illegal">> = {
  [P.Mounting]: { [E.Mounted]: P.Mounted, [E.MountFailed]: P.Failed, [E.SwapStarted]: "illegal", [E.SwapSettled]: "illegal", [E.SwapLost]: "illegal", [E.Updated]: "illegal", [E.DrainStarted]: "illegal", [E.DrainCancelled]: "illegal", [E.Unmount]: P.Unmounting },
  [P.Mounted]: { [E.Mounted]: "illegal", [E.MountFailed]: "illegal", [E.SwapStarted]: P.Swapping, [E.SwapSettled]: "illegal", [E.SwapLost]: "illegal", [E.Updated]: P.Mounted, [E.DrainStarted]: P.Draining, [E.DrainCancelled]: "illegal", [E.Unmount]: P.Unmounting },
  [P.Swapping]: { [E.Mounted]: "illegal", [E.MountFailed]: "illegal", [E.SwapStarted]: "illegal", [E.SwapSettled]: P.Mounted, [E.SwapLost]: P.Lost, [E.Updated]: "illegal", [E.DrainStarted]: "illegal", [E.DrainCancelled]: "illegal", [E.Unmount]: P.Unmounting },
  [P.Failed]: { [E.Mounted]: "illegal", [E.MountFailed]: "illegal", [E.SwapStarted]: "illegal", [E.SwapSettled]: "illegal", [E.SwapLost]: "illegal", [E.Updated]: P.Mounted, [E.DrainStarted]: "illegal", [E.DrainCancelled]: "illegal", [E.Unmount]: P.Unmounting },
  [P.Disabled]: { [E.Mounted]: "illegal", [E.MountFailed]: "illegal", [E.SwapStarted]: "illegal", [E.SwapSettled]: "illegal", [E.SwapLost]: "illegal", [E.Updated]: P.Mounted, [E.DrainStarted]: "illegal", [E.DrainCancelled]: "illegal", [E.Unmount]: P.Unmounting },
  [P.Lost]: { [E.Mounted]: "illegal", [E.MountFailed]: "illegal", [E.SwapStarted]: "illegal", [E.SwapSettled]: "illegal", [E.SwapLost]: "illegal", [E.Updated]: "illegal", [E.DrainStarted]: "illegal", [E.DrainCancelled]: "illegal", [E.Unmount]: P.Unmounting },
  [P.Draining]: { [E.Mounted]: "illegal", [E.MountFailed]: "illegal", [E.SwapStarted]: "illegal", [E.SwapSettled]: "illegal", [E.SwapLost]: "illegal", [E.Updated]: "illegal", [E.DrainStarted]: "illegal", [E.DrainCancelled]: P.Mounted, [E.Unmount]: P.Unmounting },
  [P.Unmounting]: { [E.Mounted]: "illegal", [E.MountFailed]: "illegal", [E.SwapStarted]: "illegal", [E.SwapSettled]: "illegal", [E.SwapLost]: "illegal", [E.Updated]: "illegal", [E.DrainStarted]: "illegal", [E.DrainCancelled]: "illegal", [E.Unmount]: P.Unmounting },
};

describe("pluginStep: every phase against every event", () => {
  for (const phase of Object.values(PluginPhase)) {
    for (const kind of Object.values(PluginEventKind)) {
      const want = TABLE[phase][kind];
      test(`${phase} + ${kind} -> ${want}`, () => {
        if (want === "illegal") {
          expect(() => pluginStep(recordIn(phase), EVENTS[kind])).toThrow(IllegalPluginTransition);
        } else {
          expect(pluginStep(recordIn(phase), EVENTS[kind]).phase).toBe(want);
        }
      });
    }
  }

  test("a failed or lost record carries the error; a mounted one does not", () => {
    expect(pluginStep(recordIn(P.Mounting), EVENTS[E.MountFailed])).toMatchObject({ phase: P.Failed, error: "bad" });
    expect(pluginStep(recordIn(P.Swapping), EVENTS[E.SwapLost])).toMatchObject({ phase: P.Lost, error: "gone" });
    expect("error" in pluginStep(recordIn(P.Failed), EVENTS[E.Updated])).toBe(false);
  });

  test("a disabled row starts disabled, an enabled one mounting", () => {
    expect(pluginStart(row(false), PluginVia.Loader).phase).toBe(P.Disabled);
    expect(pluginStart(row(true), PluginVia.Reloader).phase).toBe(P.Mounting);
  });
});

describe("pluginStatus", () => {
  const cases: [PluginPhase, number | undefined, boolean, PluginStatus][] = [
    [P.Mounting, undefined, false, PluginStatus.Loading],
    [P.Swapping, undefined, false, PluginStatus.Swapping],
    [P.Failed, undefined, false, PluginStatus.Failed],
    [P.Disabled, undefined, false, PluginStatus.Disabled],
    [P.Lost, undefined, false, PluginStatus.Lost],
    [P.Unmounting, undefined, false, PluginStatus.Unloading],
    [P.Mounted, CordisFiberState.Active, false, PluginStatus.Active],
    [P.Mounted, CordisFiberState.Pending, false, PluginStatus.Pending],
    [P.Mounted, CordisFiberState.Loading, false, PluginStatus.Loading],
    [P.Mounted, CordisFiberState.Active, true, PluginStatus.Failed],
    [P.Mounted, undefined, false, PluginStatus.Lost],
  ];
  test.each(cases)("%s with fiber %p (failed %p) reads %s", (phase, fiber, failed, status) => {
    expect(pluginStatus(recordIn(phase), fiber, failed)).toBe(status);
  });

  test("Cordis' fiber states are the numbers this table names", async () => {
    const root = new Context();
    const seen: Record<string, number> = {};
    const plug = (plugin: unknown): { state: number } & PromiseLike<unknown> => (root.plugin as unknown as (plugin: unknown) => never)(plugin);
    const waiting = plug({ name: "waits", inject: ["nothing-provides-this"], apply() {} });
    seen["pending"] = waiting.state;
    const active = plug({ name: "works", apply() {} });
    await active;
    seen["active"] = active.state;
    const failing = plug({
      name: "throws",
      apply() {
        throw new Error("no");
      },
    });
    try {
      await failing;
    } catch {
      // the fiber settles failed
    }
    seen["failed"] = failing.state;
    expect(fiberStatus(seen["pending"]!)).toBe(PluginStatus.Pending);
    expect(fiberStatus(seen["active"]!)).toBe(PluginStatus.Active);
    expect(fiberStatus(seen["failed"]!)).toBe(PluginStatus.Failed);
    await root.fiber.dispose();
  });
});

describe("the kernel and watch phases", () => {
  test("dispose goes running, disposing, disposed, and never back", () => {
    expect(kernelStep(KernelPhase.Running, KernelEventKind.Dispose)).toBe(KernelPhase.Disposing);
    expect(kernelStep(KernelPhase.Disposing, KernelEventKind.Dispose)).toBe(KernelPhase.Disposing);
    expect(kernelStep(KernelPhase.Disposing, KernelEventKind.Disposed)).toBe(KernelPhase.Disposed);
    expect(kernelStep(KernelPhase.Disposed, KernelEventKind.Dispose)).toBe(KernelPhase.Disposed);
  });

  const watchCases: [WatchPhase, WatchEventKind, WatchPhase][] = [
    [WatchPhase.Idle, WatchEventKind.Watch, WatchPhase.Watching],
    [WatchPhase.Idle, WatchEventKind.Unwatch, WatchPhase.Idle],
    [WatchPhase.Idle, WatchEventKind.Stop, WatchPhase.Stopped],
    [WatchPhase.Watching, WatchEventKind.Watch, WatchPhase.Watching],
    [WatchPhase.Watching, WatchEventKind.Unwatch, WatchPhase.Idle],
    [WatchPhase.Watching, WatchEventKind.Stop, WatchPhase.Stopped],
    [WatchPhase.Stopped, WatchEventKind.Watch, WatchPhase.Stopped],
    [WatchPhase.Stopped, WatchEventKind.Unwatch, WatchPhase.Stopped],
    [WatchPhase.Stopped, WatchEventKind.Stop, WatchPhase.Stopped],
  ];
  test.each(watchCases)("watch %s + %s -> %s", (phase, event, next) => {
    expect(watchStep(phase, event)).toBe(next);
  });
});

describe("KeyedQueue", () => {
  test("one key runs in order, one at a time; another key does not wait; a throw does not stop the next", async () => {
    const queue = new KeyedQueue();
    const log: string[] = [];
    const slow = queue.run("a", async () => {
      log.push("a1 start");
      await new Promise((resolve) => setTimeout(resolve, 30));
      log.push("a1 end");
    });
    const failing = queue.run("a", async () => {
      log.push("a2");
      throw new Error("no");
    });
    const after = queue.run("a", async () => {
      log.push("a3");
    });
    await queue.run("b", async () => {
      log.push("b");
    });
    expect(log).toEqual(["a1 start", "b"]);
    await slow;
    await expect(failing).rejects.toThrow("no");
    await after;
    expect(log).toEqual(["a1 start", "b", "a1 end", "a2", "a3"]);
    await queue.idle();
  });
});
