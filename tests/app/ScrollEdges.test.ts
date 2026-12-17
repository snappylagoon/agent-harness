import { describe, expect, test } from "bun:test";

import { fadeMask, fadeMaskStyle, scrollEdges } from "@agent-harness/app/lib/ScrollEdges";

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

describe("fadeMaskStyle", () => {
  const fade = fadeMask({ top: false, bottom: true });
  test("nothing fades, no style", () => {
    expect(fadeMaskStyle(undefined, 8)).toBeUndefined();
  });
  test("no scrollbar room: the feather alone", () => {
    expect(fadeMaskStyle(fade, 0)).toEqual({ maskImage: fade, WebkitMaskImage: fade });
  });
  test("a scrollbar: a solid strip of its width is added at the right edge", () => {
    const style = fadeMaskStyle(fade, 8);
    expect(style?.["maskImage"]).toBe(`${fade}, linear-gradient(#000, #000)`);
    expect(style?.["maskSize"]).toBe("100% 100%, 8px 100%");
    expect(style?.["maskPosition"]).toBe("0 0, 100% 0");
    expect(style?.["maskComposite"]).toBe("add");
  });
});
