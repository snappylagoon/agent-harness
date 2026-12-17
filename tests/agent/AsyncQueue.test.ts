import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AsyncQueue, AsyncQueueOverflow } from "@agent-harness/agent/harness/Queue";
import { configureHostLog, flushHostLog, resetHostLogForTests } from "@agent-harness/core/HostLog";

let dir: string | undefined;
afterEach(() => {
  resetHostLogForTests();
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

const warnings = (): number => {
  flushHostLog();
  const file = join(dir!, "host.log");
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter((line) => line.includes("queue_high_water")).length : 0;
};

const drain = async (queue: AsyncQueue<number>, count: number): Promise<number[]> => {
  const out: number[] = [];
  for (let i = 0; i < count; i += 1) out.push(await queue.get());
  return out;
};

describe("AsyncQueue high water", () => {
  test.each([
    { overflow: AsyncQueueOverflow.Warn, kept: [1, 2, 3, 4, 5], dropped: 0 },
    { overflow: AsyncQueueOverflow.DropOldest, kept: [3, 4, 5], dropped: 2 },
  ])("$overflow: one warning, items kept or the oldest dropped", async ({ overflow, kept, dropped }) => {
    dir = mkdtempSync(join(tmpdir(), "ah-queue-"));
    configureHostLog({ dir, minLevel: "debug" });
    const queue = new AsyncQueue<number>({ name: "t", highWater: 3, overflow });
    for (const n of [1, 2, 3, 4, 5]) queue.put(n);
    expect(await drain(queue, kept.length)).toEqual([...kept]);
    expect([queue.droppedCount, warnings()]).toEqual([dropped, 1]);
  });

  test("below the mark nothing is logged, and a waiting reader gets the item first", async () => {
    dir = mkdtempSync(join(tmpdir(), "ah-queue-"));
    configureHostLog({ dir, minLevel: "debug" });
    const queue = new AsyncQueue<number>({ highWater: 3 });
    const reader = queue.get();
    queue.put(1);
    queue.put(2);
    expect([await reader, queue.size, warnings()]).toEqual([1, 1, 0]);
  });
});
