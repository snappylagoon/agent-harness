import { afterEach, describe, expect, test } from "bun:test";

import { SIDEBAR_WIDTH_DEFAULT, SIDEBAR_WIDTH_KEY, SIDEBAR_WIDTH_MAX, SIDEBAR_WIDTH_MIN, clampSidebarWidth, widthAfterKey } from "@agent-harness/app/components/ui/lib/sidebar-width";
import { edgeAlign } from "@agent-harness/app/features/sidebar/EdgeAlign";
import { RAIL_WIDTH_KEY, clampRailWidth, readRailWidth, saveRailWidth } from "@agent-harness/app/components/ui/lib/shell-navigation-width";

// The sidebar's width and the tooltip alignment of a button row, as tables. The DOM side (drag, keys, ARIA) is in SidebarUi.tsx.

describe("clampSidebarWidth", () => {
  test.each([
    [100, SIDEBAR_WIDTH_MIN],
    [SIDEBAR_WIDTH_MIN, SIDEBAR_WIDTH_MIN],
    [300.4, 300],
    [SIDEBAR_WIDTH_MAX, SIDEBAR_WIDTH_MAX],
    [900, SIDEBAR_WIDTH_MAX],
    [Number.NaN, SIDEBAR_WIDTH_DEFAULT],
  ])("%p becomes %p", (width, clamped) => {
    expect(clampSidebarWidth(width)).toBe(clamped);
  });
});

describe("widthAfterKey", () => {
  test.each([
    [256, "ArrowRight", 272],
    [256, "ArrowLeft", 240],
    [SIDEBAR_WIDTH_MIN, "ArrowLeft", SIDEBAR_WIDTH_MIN],
    [SIDEBAR_WIDTH_MAX, "ArrowRight", SIDEBAR_WIDTH_MAX],
    [300, "Home", SIDEBAR_WIDTH_MIN],
    [300, "End", SIDEBAR_WIDTH_MAX],
    [300, "a", null],
  ])("from %p, %p gives %p", (width, key, next) => {
    expect(widthAfterKey(width, key)).toBe(next);
  });
});

describe("shell rail states", () => {
  test.each([
    [-Number.MAX_VALUE, 40], [40, 40], [99.99, 40], [100, 160], [100.01, 160],
    [160, 160], [176, 160], [200, 160], [Number.MAX_VALUE, 160],
    [Number.NaN, 40], [Infinity, 40], [-Infinity, 40],
  ] as const)("candidate %p normalizes to %p", (candidate, width) => {
    expect(clampRailWidth(candidate)).toBe(width);
  });
});

describe("the stored width", () => {
  const storage = Object.getOwnPropertyDescriptor(globalThis, "window");
  afterEach(() => {
    if (storage === undefined) {
      Reflect.deleteProperty(globalThis, "window");
    } else {
      Object.defineProperty(globalThis, "window", storage);
    }
  });
  const withStorage = (store: Record<string, string>, blocked = false) => {
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        get localStorage() {
          if (blocked) {
            throw new Error("blocked");
          }
          return { getItem: (key: string) => store[key] ?? null, setItem: (key: string, value: string) => void (store[key] = value), removeItem: (key: string) => void delete store[key] };
        },
      },
    });
  };

  test.each([
    ["nothing stored", undefined, false, SIDEBAR_WIDTH_DEFAULT],
    ["a width", "320", false, 320],
    ["too wide", "9000", false, SIDEBAR_WIDTH_MAX],
    ["garbage", "wide", false, SIDEBAR_WIDTH_DEFAULT],
    ["a blocked storage", undefined, true, SIDEBAR_WIDTH_DEFAULT],
  ] as const)("read with %s gives %p", async (_name, stored, blocked, expected) => {
    const { readSidebarWidth } = await import("@agent-harness/app/components/ui/lib/sidebar-width");
    withStorage(stored === undefined ? {} : { [SIDEBAR_WIDTH_KEY]: stored }, blocked);
    expect(readSidebarWidth()).toBe(expected);
  });

  test("save keeps a width, drops the key at the default, and survives a blocked storage", async () => {
    const { saveSidebarWidth } = await import("@agent-harness/app/components/ui/lib/sidebar-width");
    const store: Record<string, string> = {};
    withStorage(store);
    saveSidebarWidth(300);
    expect(store[SIDEBAR_WIDTH_KEY]).toBe("300");
    saveSidebarWidth(SIDEBAR_WIDTH_DEFAULT);
    expect(SIDEBAR_WIDTH_KEY in store).toBe(false);
    withStorage({}, true);
    expect(() => saveSidebarWidth(300)).not.toThrow();
  });

  test.each([
    [undefined, 40], ["160", 160], ["176", 160], ["200", 160], ["1e300", 160],
    ["99", 40], ["100", 160], ["wide", 40], ["", 40], ["NaN", 40], ["Infinity", 40],
  ] as const)("stored shell width %p normalizes to %p", (stored, expected) => {
    withStorage(stored === undefined ? {} : { [RAIL_WIDTH_KEY]: stored });
    expect(readRailWidth()).toBe(expected);
  });

  test("shell storage saves only stable widths and survives blocked storage", () => {
    const store: Record<string, string> = {};
    withStorage(store);
    saveRailWidth(176);
    expect(store[RAIL_WIDTH_KEY]).toBe("160");
    saveRailWidth(Number.NaN);
    expect(store[RAIL_WIDTH_KEY]).toBe("40");
    withStorage({}, true);
    expect(readRailWidth()).toBe(40);
    expect(() => saveRailWidth(160)).not.toThrow();
  });
});

describe("edgeAlign", () => {
  test.each([
    [0, 4, "start"],
    [1, 4, "center"],
    [2, 4, "center"],
    [3, 4, "end"],
    [0, 1, "start"],
  ] as const)("button %p of %p aligns %p", (index, count, align) => {
    expect(edgeAlign(index, count)).toBe(align);
  });
});
