import { describe, expect, test } from "bun:test";

import { jsonCopy } from "@agent-harness/core/JsonCopy";

describe("jsonCopy is a deep copy as JSON would write it, with bytes kept", () => {
  test.each([
    ["a date is its text", { at: new Date(0) }, { at: "1970-01-01T00:00:00.000Z" }],
    ["undefined and functions are left out, in an array they are null", { a: undefined, f: () => 1, l: [undefined, 1] }, { l: [null, 1] }],
    ["NaN and infinity are null", { n: Number.NaN, i: Number.POSITIVE_INFINITY, ok: 2 }, { n: null, i: null, ok: 2 }],
    ["toJSON is honoured", { x: { toJSON: () => "as text" } }, { x: "as text" }],
    ["bytes stay bytes", { data: new Uint8Array([1, 2]) }, { data: new Uint8Array([1, 2]) }],
  ])("%s", (_name, value, expected) => {
    expect(jsonCopy(value)).toEqual(expected as never);
  });

  test("the copy shares nothing with the original, bytes included", () => {
    const bytes = new Uint8Array([1]);
    const copy = jsonCopy({ bytes, list: [{ a: 1 }] });
    copy.bytes[0] = 9;
    copy.list[0]!.a = 2;
    expect(bytes[0]).toBe(1);
  });
});
