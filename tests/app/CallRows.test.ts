import { describe, expect, test } from "bun:test";

import { callRowCells } from "@agent-harness/app/features/chat/CallRows";

const BASE = { purpose: "turn", step: 2, inputTokens: 4, outputTokens: 319, costUsd: "0.0012", priced: true, context: { reported: true, requestTokens: 4200 } };

describe("callRowCells", () => {
  test.each([
    ["reported context, no cache", BASE, ["4.2k", "4", "319", "-"]],
    ["estimated context is marked", { ...BASE, context: { reported: false, requestTokens: 900 } }, ["~900", "4", "319", "-"]],
    ["no context", { ...BASE, context: null }, ["-", "4", "319", "-"]],
    ["cache read shows its share", { ...BASE, inputTokens: 100, cacheReadTokens: 300 }, ["4.2k", "100", "319", "75%"]],
  ] as const)("%s", (_name, call, values) => {
    const cells = callRowCells(call);
    expect(cells.figures.map(([, value]) => value)).toEqual([...values]);
    expect(cells.figures.map(([label]) => label)).toEqual(["context", "in", "out", "cached"]);
    expect(cells.title).toBe("turn 2");
  });

  test("an unpriced call says so instead of a cost", () => {
    expect(callRowCells({ ...BASE, priced: false }).cost).toBe("unpriced");
  });
});
