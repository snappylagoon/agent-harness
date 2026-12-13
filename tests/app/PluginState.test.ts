import { afterEach, describe, expect, test } from "bun:test";

import { clearPluginState, readPluginState, writePluginState } from "@agent-harness/app/lib/PluginState";

// The per-plugin store (`agh.plugin.<owner>.<key>`): JSON in localStorage, never throws, and works with no storage at all.

const original = Object.getOwnPropertyDescriptor(globalThis, "window");
afterEach(() => {
  if (original === undefined) {
    Reflect.deleteProperty(globalThis, "window");
  } else {
    Object.defineProperty(globalThis, "window", original);
  }
});

const withStorage = (store: Record<string, string>, blocked = false): void => {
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

describe("plugin state", () => {
  test("a value is saved as JSON under the namespaced key and read back", () => {
    const store: Record<string, string> = {};
    withStorage(store);
    writePluginState("pomodoro", "timer", { left: 90 });
    expect(store["agh.plugin.pomodoro.timer"]).toBe('{"left":90}');
    expect(readPluginState("pomodoro", "timer")).toEqual({ left: 90 });
  });

  test.each([
    ["nothing saved", {}, null],
    ["a value that is not JSON", { "agh.plugin.a.k": "{oops" }, null],
  ])("read with %s gives null", (_name, store, expected) => {
    withStorage(store);
    expect(readPluginState("a", "k")).toBe(expected);
  });

  test("with a blocked storage nothing throws and the value stays for the session", () => {
    withStorage({}, true);
    expect(() => writePluginState("blocked", "k", 5)).not.toThrow();
    expect(readPluginState("blocked", "k")).toBe(5);
    clearPluginState("blocked", "k");
    expect(readPluginState("blocked", "k")).toBeNull();
  });
});
