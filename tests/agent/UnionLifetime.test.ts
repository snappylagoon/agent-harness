import { describe, expect, test } from "bun:test";

import type { IAiToolRuntime } from "@agent-harness/agent/tools/Contract";
import { AiToolUnion } from "@agent-harness/agent/tools/Union";

function counting(): { runtime: IAiToolRuntime; opened: number; closed: number } {
  const state = { opened: 0, closed: 0 };
  const runtime = {
    open: async () => void (state.opened += 1),
    aclose: async () => void (state.closed += 1),
    tools: async () => [],
    invoke: async () => {
      throw new Error("unused");
    },
  } as unknown as IAiToolRuntime;
  return Object.assign(state, { runtime });
}

describe("a union's lifetime", () => {
  test("opened twice, it opens its runtimes once and closes them once", async () => {
    const inner = counting();
    const union = new AiToolUnion([inner.runtime]);
    await Promise.all([union.open(), union.open()]);
    await union.open();
    await union.aclose();
    expect([inner.opened, inner.closed]).toEqual([1, 1]);
  });
});
