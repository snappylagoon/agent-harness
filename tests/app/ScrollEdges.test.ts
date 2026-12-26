import { describe, expect, test } from "bun:test";

import { fadeMask, fadeMaskFor, fadeMaskStyle, feather, scrollEdges } from "@agent-harness/app/lib/ScrollEdges";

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
  const fade = fadeMask({ top: false, bottom: true })!;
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

const box = (scrollTop: number, clientHeight = 400, scrollHeight = 1000) => ({ scrollTop, clientHeight, scrollHeight });

describe("feather: shown only with content beyond the edge, shrinking as the edge nears", () => {
  test.each<[what: string, scrollTop: number, clientHeight: number, scrollHeight: number, size: number, inset: number, top: number, bottom: number]>([
    ["at the very top: no top feather", 0, 400, 1000, 24, 0, 0, 24],
    ["near the top: as small as the distance", 10, 400, 1000, 24, 0, 10, 24],
    ["a fraction from the top: under the slack, none", 0.4, 400, 1000, 24, 0, 0, 24],
    ["in the middle: both at full size", 300, 400, 1000, 24, 0, 24, 24],
    ["near the bottom: as small as the distance", 590, 400, 1000, 24, 0, 24, 10],
    ["at the very bottom: no bottom feather", 600, 400, 1000, 24, 0, 24, 0],
    ["a fraction from the bottom: under the slack, none", 599.5, 400, 1000, 24, 0, 24, 0],
    ["fractional position between: the exact distance", 12.5, 400, 1000, 24, 0, 12.5, 24],
    ["past the end (overscroll): clamped, no bottom", 650, 400, 1000, 24, 0, 24, 0],
    ["above the start (overscroll): clamped, no top", -20, 400, 1000, 24, 0, 0, 24],
    ["content fits: none", 0, 400, 400, 24, 0, 0, 0],
    ["content a pixel taller: still fits", 0, 400, 401, 24, 0, 0, 0],
    ["a bigger feather eases over a longer distance", 30, 400, 1000, 48, 0, 30, 48],
    ["a smaller feather", 300, 400, 1000, 8, 0, 8, 8],
    ["an inset is not part of the size", 10, 400, 1000, 24, 40, 10, 24],
    ["a range under two feathers: both shrink, in proportion", 20, 100, 140, 24, 0, 20, 20],
    ["a range under two feathers: scaled to the room", 20, 30, 70, 24, 0, 15, 15],
    ["the inset takes room from the two feathers", 20, 60, 100, 24, 20, 20, 20],
  ])("%s", (_what, scrollTop, clientHeight, scrollHeight, size, inset, top, bottom) => {
    const result = feather({ scrollTop, clientHeight, scrollHeight }, size, inset);
    expect(result.top).toBeCloseTo(top, 5);
    expect(result.bottom).toBeCloseTo(bottom, 5);
  });

  test("the two feathers never overlap, whatever the box", () => {
    for (const clientHeight of [10, 30, 47, 60, 100]) {
      for (let scrollTop = 0; scrollTop <= 200; scrollTop += 7) {
        const { top, bottom } = feather(box(scrollTop, clientHeight, clientHeight + 200), 24, 8);
        expect(top + bottom).toBeLessThanOrEqual(Math.max(0, clientHeight - 8) + 1e-9);
      }
    }
  });
});

describe("fadeMaskFor", () => {
  test.each<[what: string, scrollTop: number, inset: number, expected: string | undefined]>([
    ["at the top: the bottom feather only", 0, 0, "linear-gradient(to bottom, #000, #000, #000 calc(100% - 24px), transparent)"],
    ["near the top: a short top feather", 10, 0, "linear-gradient(to bottom, transparent, #000 10px, #000 calc(100% - 24px), transparent)"],
    ["in the middle: both", 300, 0, "linear-gradient(to bottom, transparent, #000 24px, #000 calc(100% - 24px), transparent)"],
    ["near the bottom: a short bottom feather", 590, 0, "linear-gradient(to bottom, transparent, #000 24px, #000 calc(100% - 10px), transparent)"],
    ["at the bottom: the top feather only", 600, 0, "linear-gradient(to bottom, transparent, #000 24px, #000, #000)"],
    ["the inset stays clear and the top feather starts below it", 300, 40, "linear-gradient(to bottom, #000 0px, #000 40px, transparent 40px, #000 64px, #000 calc(100% - 24px), transparent)"],
    ["at the top the inset changes nothing", 0, 40, "linear-gradient(to bottom, #000, #000, #000 calc(100% - 24px), transparent)"],
  ])("%s", (_what, scrollTop, inset, expected) => {
    expect(fadeMaskFor(box(scrollTop), 24, inset)).toBe(expected);
  });
  test("content that fits has no mask", () => {
    expect(fadeMaskFor(box(0, 400, 400))).toBeUndefined();
  });
  test("a horizontal box fades to the right", () => {
    expect(fadeMaskFor(box(0), 24, 0, "x")).toBe("linear-gradient(to right, #000, #000, #000 calc(100% - 24px), transparent)");
  });
  test("a horizontal scrollbar strip is added at the bottom edge", () => {
    const style = fadeMaskStyle(fadeMaskFor(box(0), 24, 0, "x"), 8, "x");
    expect(style?.["maskSize"]).toBe("100% 100%, 100% 8px");
    expect(style?.["maskPosition"]).toBe("0 0, 0 100%");
  });
});

describe("the apron ratio (feather over size): 0 at an edge, growing to 1", () => {
  test.each([
    ["at the very bottom", 600, 400, 1000, 0, 1],
    ["at the very top", 0, 400, 1000, 1, 0],
    ["10px above the bottom", 590, 400, 1000, 10 / 24, 1],
    ["10px below the top", 10, 400, 1000, 1, 10 / 24],
    ["far from both edges", 300, 400, 1000, 1, 1],
    ["content fits", 0, 400, 400, 0, 0],
  ])("%s", (_name, scrollTop, clientHeight, scrollHeight, bottom, top) => {
    const result = feather({ scrollTop, clientHeight, scrollHeight });
    expect(Math.min(1, result.bottom / 24)).toBeCloseTo(bottom);
    expect(Math.min(1, result.top / 24)).toBeCloseTo(top);
  });
});
