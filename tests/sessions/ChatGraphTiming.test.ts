import { describe, expect, test } from "bun:test";

import { MEMORY_TIMING, MemoryExtractOptionsSchema, memoryTimingOf } from "@agent-harness/core";
import { Afterwards, FactExtraction } from "@agent-harness/agent/default/nodes/Operations";
import { chatGraph } from "@agent-harness/sessions/graphs/Chat";
import { SessionConfigSchema } from "@agent-harness/sessions/records/Settings";

function hasFacts(operations: unknown): boolean {
  const graph = chatGraph(SessionConfigSchema.parse({ operations }));
  const afterwards = [...graph.nodes.values()].filter((node): node is Afterwards => node instanceof Afterwards);
  return afterwards.some((node) => (node as unknown as { nodes: unknown[] }).nodes.some((inner) => inner instanceof FactExtraction));
}

describe("the chat graph and memory.extract timing", () => {
  test.each([
    ["in_turn", { memory: { enabled: true, options: { timing: "in_turn" } } }, true],
    ["after_turn", { memory: { enabled: true, options: { timing: "after_turn" } } }, false],
    ["unset (after_turn)", { memory: { enabled: true } }, false],
    ["in_turn but disabled", { memory: { enabled: false, options: { timing: "in_turn" } } }, false],
  ] as const)("%s: FactExtraction in the graph is %p", (_name, operations, expected) => {
    expect(hasFacts(operations)).toBe(expected);
  });
});

describe("the timing option", () => {
  test.each(Object.values(MEMORY_TIMING))("the schema accepts %s", (timing) => {
    expect(MemoryExtractOptionsSchema.safeParse({ timing }).success).toBe(true);
  });

  test("the schema refuses another value", () => {
    expect(MemoryExtractOptionsSchema.safeParse({ timing: "later" }).success).toBe(false);
  });

  test("an unset timing reads as after_turn", () => {
    expect(memoryTimingOf({})).toBe(MEMORY_TIMING.AfterTurn);
  });
});
