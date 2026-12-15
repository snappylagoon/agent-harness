import { describe, expect, test } from "bun:test";

import { fadeMask, scrollEdges } from "@agent-harness/app/lib/ScrollEdges";

describe("scrollEdges", () => {
  test.each([
    ["content fits", 0, 400, 400, false, false],
    ["at the top", 0, 400, 1000, false, true],
    ["in the middle", 300, 400, 1000, true, true],
    ["at the end", 600, 400, 1000, true, false],
    ["fractional end", 599.5, 400, 1000, true, false],
    ["fractional top", 0.4, 400, 1000, false, true],
  ])("%s", (_name, scrollTop, clientHeight, scrollHeight, top, bottom) => {
    expect(scrollEdges({ scrollTop, clientHeight, scrollHeight })).toEqual({ top, bottom });
  });
});

describe("fadeMask", () => {
  test("no mask when neither edge has more", () => {
    expect(fadeMask({ top: false, bottom: false })).toBeUndefined();
  });
  test("fades only the edge with more content", () => {
    expect(fadeMask({ top: false, bottom: true })).toContain("#000, #000, #000 calc(100% - 24px), transparent");
    expect(fadeMask({ top: true, bottom: false })).toContain("transparent, #000 24px, #000, #000");
  });
});
