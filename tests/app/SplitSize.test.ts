import { afterEach, describe, expect, test } from "bun:test";

import { SPLIT_DEFAULT, SPLIT_KEY, clampFraction, fractionAfterKey, readSplitFraction, saveSplitFraction } from "@agent-harness/app/components/ui/lib/split-size";

// The sidebar split as tables: a column of 500 px with a 100 px top and a 150 px bottom minimum allows 0.2 to 0.7.
const TOTAL = 500;
const [TOP, BOTTOM] = [100, 150];

describe("clampFraction", () => {
  test.each([
    [0.05, 0.2],
    [0.4, 0.4],
    [0.95, 0.7],
    [Number.NaN, SPLIT_DEFAULT],
  ])("%p becomes %p", (fraction, clamped) => {
    expect(clampFraction(fraction, TOTAL, TOP, BOTTOM)).toBe(clamped);
  });

  test("a column too small for both minimums gives the default", () => {
    expect(clampFraction(0.9, 200, TOP, BOTTOM)).toBe(SPLIT_DEFAULT);
  });
});

describe("fractionAfterKey", () => {
  test.each([
    [0.5, "ArrowUp", 0.45],
    [0.5, "ArrowDown", 0.55],
    [0.2, "ArrowUp", 0.2],
    [0.7, "ArrowDown", 0.7],
    [0.5, "Home", 0.2],
    [0.5, "End", 0.7],
    [0.5, "a", null],
  ])("from %p, %p gives %p", (fraction, key, next) => {
    expect(fractionAfterKey(fraction, key, TOTAL, TOP, BOTTOM)).toBe(next);
  });
});

describe("the stored fraction", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  afterEach(() => {
    if (original === undefined) {
      Reflect.deleteProperty(globalThis, "window");
    } else {
      Object.defineProperty(globalThis, "window", original);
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
    ["nothing stored", undefined, false, SPLIT_DEFAULT],
    ["a fraction", "0.4", false, 0.4],
    ["above one", "1.5", false, SPLIT_DEFAULT],
    ["garbage", "tall", false, SPLIT_DEFAULT],
    ["a negative number", "-0.2", false, SPLIT_DEFAULT],
    ["a blocked storage", undefined, true, SPLIT_DEFAULT],
  ] as const)("read with %s gives %p", (_name, stored, blocked, expected) => {
    withStorage(stored === undefined ? {} : { [SPLIT_KEY]: stored }, blocked);
    expect(readSplitFraction()).toBe(expected);
  });

  test("save keeps a fraction, drops the key at the default, and survives a blocked storage", () => {
    const store: Record<string, string> = {};
    withStorage(store);
    saveSplitFraction(0.4);
    expect(store[SPLIT_KEY]).toBe("0.4");
    saveSplitFraction(SPLIT_DEFAULT);
    expect(SPLIT_KEY in store).toBe(false);
    withStorage({}, true);
    expect(() => saveSplitFraction(0.4)).not.toThrow();
  });
});
