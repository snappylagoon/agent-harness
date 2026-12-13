import { describe, expect, test } from "bun:test";

import { NOT_SHOWN, STORED_MARKER, cutWithin, shown, wellFormedPrefix } from "@agent-harness/core/Truncate";

describe("shown", () => {
  test.each([
    ["fits", "abcde", 5, "abcde"],
    ["one over", "abcdef", 5, "abcde…[1 more characters not shown]"],
    ["an emoji at the cut is left out whole", "abcd😀efgh", 5, "abcd…[6 more characters not shown]"],
    ["an emoji that fits is kept", "abcd😀efgh", 6, "abcd😀…[4 more characters not shown]"],
    ["accents and CJK are one unit each", "héllo世界", 3, "hél…[4 more characters not shown]"],
    ["a limit of zero", "abc", 0, "…[3 more characters not shown]"],
  ])("%s", (_name, text, limit, expected) => {
    const out = shown(text, limit);
    expect(out).toBe(expected);
    expect(out.isWellFormed()).toBe(true);
  });

  test("the marker is read back by NOT_SHOWN with its count", () => {
    expect(NOT_SHOWN.exec(shown("x".repeat(30), 10))?.[1]).toBe("20");
  });
});

describe("cutWithin", () => {
  test.each([
    ["fits", "abc", 3, "abc"],
    ["marker counted inside the limit", "x".repeat(40), 20, `${"x".repeat(20 - STORED_MARKER.length)}${STORED_MARKER}`],
    ["a limit the marker does not fit in", "abcdefghij", 5, "abcde"],
    ["an emoji at the cut", `${"x".repeat(7)}😀${"y".repeat(20)}`, 20, `${"x".repeat(7)}${STORED_MARKER}`],
  ])("%s", (_name, text, limit, expected) => {
    const out = cutWithin(text, limit);
    expect(out).toBe(expected);
    expect(out.length).toBeLessThanOrEqual(limit);
  });
});

test("wellFormedPrefix never ends on half an emoji", () => {
  expect(wellFormedPrefix("a😀", 2)).toBe("a");
  expect(wellFormedPrefix("a😀", 3)).toBe("a😀");
});
