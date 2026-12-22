import { describe, expect, test } from "bun:test";

import { jsonCopy, yamlScalar, yamlText } from "@agent-harness/core";

const back = (value: unknown): unknown => Bun.YAML.parse(yamlText(value));
const same = (value: unknown): unknown => jsonCopy(value);

const STRINGS = [
  "plain", "two words", "", " lead", "trail ", "yes", "No", "null", "~", "123", "1e5", "0x1f", "-5", "- dash", "# hash", "a: b", "a #b", "quote \"x\" 'y'",
  "tab\there", "ünï ✓ 日本", "path/to/file.ts", "C:\\Users\\x", "{a}", "[a]", "*star", "&anchor", "!tag", "%dir", "@at", "`tick`", "a\nb", "a\nb\n", "a\n\nb",
  "a\n\n", "\na", " a\nb", "a\n b", "a\n\tb", "a \nb ", "a\r\nb", "a\u0000b", "line1\nkey: value\n- item\n# not a comment", "x\n\n\ny", "\n", "---", "...", "a\u2028b",
];

describe("yamlText round trip", () => {
  test.each(STRINGS.map((text) => [JSON.stringify(text), text] as const))("string %s", (_name, text) => {
    expect(back({ v: text })).toEqual({ v: text });
    expect(back([text])).toEqual([text]);
    expect(back({ list: [{ k: text, n: 1 }] })).toEqual({ list: [{ k: text, n: 1 }] });
  });

  test.each([
    ["scalar root", 5],
    ["null root", null],
    ["string root", "a\nb"],
    ["empty containers", { a: [], b: {}, c: [[]], d: [{}] }],
    ["nested lists", { a: [[1, 2], [3, [4, "x y"]]] }],
    ["keys that need quotes", { "a b": 1, "1": 2, yes: 3, "x:y": 4, "": 5 }],
    ["mixed list", [1, "a", null, true, { k: "v\nw" }, ["z"]]],
    ["a read result", { session_id: "s_1", truncated: false, next_cursor: null, turns: [{ turn_id: "t1", position: 1, edges: [{ edge: "first", message_id: "m1", role: "user", parts: [{ kind: "text", text: "Fix the bug:\n\n```ts\nconst a = 1;\n```\nThanks" }] }] }] }],
    ["undefined and dates follow JSON", { a: undefined, d: new Date("2026-12-22T12:00:00Z"), n: Number.NaN }],
  ])("%s", (_name, value) => {
    expect(back(value)).toEqual(same(value));
  });

  test("multi-line text is a block, not an escaped line", () => {
    expect(yamlText({ text: "a\nb" })).toBe("text: |-\n  a\n  b");
    expect(yamlText({ text: "a\nb\n" })).toBe("text: |\n  a\n  b");
    expect(yamlText({ text: "a\u0000\nb" })).toContain('"a\\u0000\\nb"');
  });

  test("a hostile value cannot add a key or end the block", () => {
    const text = "x\nsecret: injected\n- more";
    const parsed = back({ note: text, after: "ok" }) as Record<string, unknown>;
    expect(Object.keys(parsed)).toEqual(["note", "after"]);
    expect(parsed["note"]).toBe(text);
  });
});

describe("yamlScalar", () => {
  test.each([["abc", "abc"], ["", '""'], ["a: b", '"a: b"'], ["a\nb", '"a\\nb"']])("%p", (input, out) => {
    expect(yamlScalar(input)).toBe(out);
  });
});
