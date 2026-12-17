import { describe, expect, test } from "bun:test";

import { decodePluginCursor, encodePluginCursor, parsePluginFilter, parsePluginOrder } from "@agent-harness/core";

// The plugin data filter language (docs/PLUGIN_DATA.md, "Filter and query"): one table over the parser.

const manifest = { fields: { title: { type: "text" }, n: { type: "int" }, done: { type: "bool" }, blob: { type: "json" } } } as never;
const deep = (levels: number): unknown => (levels === 0 ? { field: "n", op: "eq", value: 1 } : { not: deep(levels - 1) });
const wide = { and: Array.from({ length: 65 }, () => ({ field: "n", op: "eq", value: 1 })) };

describe("parsePluginFilter", () => {
  const rows: readonly [string, unknown, boolean][] = [
    ["eq", { field: "title", op: "eq", value: "a" }, true],
    ["ne", { field: "n", op: "ne", value: 2 }, true],
    ["range", { field: "n", op: "gte", value: 2 }, true],
    ["in", { field: "title", op: "in", value: ["a", "b"] }, true],
    ["prefix", { field: "title", op: "prefix", value: "ab" }, true],
    ["exists", { field: "title", op: "exists" }, true],
    ["built-in", { field: "updated_at", op: "lt", value: 5 }, true],
    ["and, or, not", { and: [{ or: [{ field: "done", op: "eq", value: true }] }, { not: { field: "n", op: "eq", value: 1 } }] }, true],
    ["undeclared field", { field: "nope", op: "eq", value: 1 }, false],
    ["json field", { field: "blob", op: "exists" }, false],
    ["wrong value type", { field: "n", op: "eq", value: "x" }, false],
    ["range on bool", { field: "done", op: "gt", value: true }, false],
    ["prefix on int", { field: "n", op: "prefix", value: "1" }, false],
    ["empty in", { field: "n", op: "in", value: [] }, false],
    ["too deep", deep(8), false],
    ["too many nodes", wide, false],
    ["not an object", 5, false],
  ];
  test.each(rows)("%s", (_name, raw, ok) => {
    expect(parsePluginFilter(raw, manifest).ok).toBe(ok);
  });

  test("an order accepts declared fields only, and a cursor round trips", () => {
    expect(parsePluginOrder([{ field: "n", dir: "desc" }], manifest).ok).toBe(true);
    expect(parsePluginOrder([{ field: "nope" }], manifest).ok).toBe(false);
    const cursor = { values: ["é", 3, null, true], id: "a/b" };
    expect(decodePluginCursor(encodePluginCursor(cursor))).toEqual(cursor);
    expect(decodePluginCursor("%%%")).toBeNull();
  });
});
