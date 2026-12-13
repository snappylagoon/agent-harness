import { describe, expect, test } from "bun:test";

import { DrainPhase, createDrain } from "@agent-harness/app/features/attachments/Drain";

// One drain loop: pushes while it runs join it (one item at a time), and it goes Idle when empty.

describe("createDrain", () => {
  test("items pushed while draining are worked in order, one at a time, by the same loop", async () => {
    const seen: string[] = [];
    let active = 0;
    let max = 0;
    const drain = createDrain<string>(async (item) => {
      active += 1;
      max = Math.max(max, active);
      seen.push(item);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
    });
    expect(drain.phase()).toBe(DrainPhase.Idle);
    const first = drain.push(["a", "b"]);
    expect(drain.phase()).toBe(DrainPhase.Draining);
    const second = drain.push(["c"]);
    await Promise.all([first, second]);
    expect([seen, max, drain.phase()]).toEqual([["a", "b", "c"], 1, DrainPhase.Idle]);
  });

  test("a push after the queue went idle starts a new run, and an empty push does nothing", async () => {
    const seen: string[] = [];
    const drain = createDrain<string>(async (item) => void seen.push(item));
    await drain.push([]);
    expect(drain.phase()).toBe(DrainPhase.Idle);
    await drain.push(["a"]);
    await drain.push(["b"]);
    expect(seen).toEqual(["a", "b"]);
  });
});
