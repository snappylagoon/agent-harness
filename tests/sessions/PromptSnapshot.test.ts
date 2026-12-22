import { describe, expect, test } from "bun:test";

import { promptDigest } from "@agent-harness/sessions/records/index";

const parts = [{ kind: "system", name: "base", text: "You are helpful." }];
const note = { name: "note", description: "Write a note", parameters: { type: "object", properties: { a: 1, b: 2 } } };

describe("promptDigest", () => {
  test("same content gives the same digest", () => {
    expect(promptDigest(parts, [note])).toBe(promptDigest([...parts], [{ ...note }]));
    expect(promptDigest(parts, [note])).toMatch(/^[0-9a-f]{64}$/);
  });

  test("key order does not matter", () => {
    const shuffled = { parameters: { properties: { b: 2, a: 1 }, type: "object" }, description: "Write a note", name: "note" };
    expect(promptDigest(parts, [shuffled])).toBe(promptDigest(parts, [note]));
  });

  test("a missing description counts as null", () => {
    const { description: _omit, ...bare } = note;
    expect(promptDigest(parts, [bare])).toBe(promptDigest(parts, [{ ...note, description: null }]));
  });

  test.each([
    ["another tool list", parts, [note, { ...note, name: "other" }]],
    ["another tool order", parts, [{ ...note, name: "other" }, note]],
    ["another system text", [{ ...parts[0]!, text: "changed" }], [note]],
  ] as const)("%s gives another digest", (_name, otherParts, otherTools) => {
    expect(promptDigest(otherParts, otherTools)).not.toBe(promptDigest(parts, [note]));
  });
});
