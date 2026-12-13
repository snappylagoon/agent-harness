import { describe, expect, test } from "bun:test";

import { diffDocuments, lineDiff } from "@agent-harness/protocol/Diff";

const show = (before: string, after: string): string => lineDiff(before, after).map((line) => `${{ same: " ", removed: "-", added: "+" }[line.kind]}${line.text}`).join("|");

describe("lineDiff", () => {
  test.each([
    ["equal texts", "a\nb", "a\nb", " a| b"],
    ["a changed line", "a\nb\nc", "a\nx\nc", " a|-b|+x| c"],
    ["an added line", "a\nc", "a\nb\nc", " a|+b| c"],
    ["a removed line", "a\nb\nc", "a\nc", " a|-b| c"],
    ["nothing before", "", "a", "-|+a"],
  ])("%s", (_name, before, after, expected) => {
    expect(show(before, after)).toBe(expected);
  });
});

describe("diffDocuments", () => {
  test.each([
    ["identical", { a: 1, b: [1, 2] }, { a: 1, b: [1, 2] }, []],
    ["add", { a: 1 }, { a: 1, b: 2 }, [{ path: "/b", op: "add", after: 2 }]],
    ["remove", { a: 1, b: 2 }, { a: 1 }, [{ path: "/b", op: "remove", before: 2 }]],
    ["replace", { a: 1 }, { a: 2 }, [{ path: "/a", op: "replace", before: 1, after: 2 }]],
    ["nested path and escaping", { a: { "b/c": [1, 2] } }, { a: { "b/c": [1, 3] } }, [{ path: "/a/b~1c/1", op: "replace", before: 2, after: 3 }]],
    ["array growth", { a: [1] }, { a: [1, 2] }, [{ path: "/a/1", op: "add", after: 2 }]],
  ])("%s", (_name, from, to, changes) => {
    const diff = diffDocuments(from, to);
    expect(diff.changes).toEqual(changes as never);
    expect(diff.identical).toBe(changes.length === 0);
    expect(diff.text).toEqual([]);
  });

  test("a text leaf has unified hunks", () => {
    const diff = diffDocuments({ body: "a\nb\nc" }, { body: "a\nx\nc" });
    expect(diff.text).toEqual([{ path: "/body", hunks: [{ old_start: 1, old_lines: 3, new_start: 1, new_lines: 3, lines: [" a", "-b", "+x", " c"] }] }]);
  });

  test.each([
    ["a string over the cap", "x".repeat(20), "y".repeat(20)],
    ["a blob reference", "blob:abc123", "blob:def456"],
  ])("%s is compared by value, no hunks", (_name, before, after) => {
    const diff = diffDocuments({ v: before }, { v: after }, { textCap: 10 });
    expect(diff.changes).toEqual([{ path: "/v", op: "replace", before, after }]);
    expect(diff.text).toEqual([]);
  });
});
