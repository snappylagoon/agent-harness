import { describe, expect, test } from "bun:test";

import { MEMORY_TOOL, MemoryOp, memoryOpOf, memoryToolSpec } from "@agent-harness/agent/tools/Memory";

describe("the op of a memory call", () => {
  test.each([
    [{ query: "x" }, MemoryOp.Search],
    [{ op: "search", query: "x" }, MemoryOp.Search],
    [{ op: "read", id: "f1" }, MemoryOp.Read],
    [null, MemoryOp.Search],
  ])("%j is %s", (input, op) => {
    expect(memoryOpOf(input)).toBe(op);
  });

  test("the schema offers op read only when the tool can read", () => {
    const ops = (reads: boolean) => {
      const properties = memoryToolSpec(10, undefined, reads).tool.inputSchema["properties"] as Record<string, { enum?: string[] }>;
      return properties["op"]?.enum;
    };
    expect(memoryToolSpec().tool.name).toBe(MEMORY_TOOL);
    expect(ops(false)).toEqual(["search"]);
    expect(ops(true)).toEqual(["search", "read"]);
  });
});
