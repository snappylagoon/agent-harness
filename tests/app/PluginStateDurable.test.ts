import { afterEach, beforeEach, describe, expect, test } from "bun:test";

// Dom.ts installs happy-dom (the window's localStorage); it must be evaluated first.
import "./Dom";

import { clearPluginState, hydratePluginState, readPluginState, resetPluginState, setDurableStore, writePluginState } from "@agent-harness/app/lib/PluginState";
import type { DurableStore } from "@agent-harness/app/lib/PluginState";

// WebView2 does not commit pending localStorage when the app quits, so every saved value (the layout, the chat the app was left on) has a second, durable copy
// that is read back before the first render. The durable copy here is a map; the app's is IndexedDB.
function mapStore(): DurableStore & { readonly kept: Map<string, string> } {
  const kept = new Map<string, string>();
  return {
    kept,
    put: (name, value) => void kept.set(name, value),
    remove: (name) => void kept.delete(name),
    clear: () => kept.clear(),
    all: async () => Object.fromEntries(kept),
  };
}

describe("saved state with a durable copy", () => {
  let store: ReturnType<typeof mapStore>;
  beforeEach(() => {
    setDurableStore(null);
    resetPluginState();
    store = mapStore();
    setDurableStore(store);
  });
  afterEach(() => {
    setDurableStore(null);
    resetPluginState();
  });

  test("a write and a clear reach the durable copy", () => {
    writePluginState("app", "dock.last", "/sessions/s1");
    expect(store.kept.get("agh.plugin.app.dock.last")).toBe('"/sessions/s1"');
    clearPluginState("app", "dock.last");
    expect(store.kept.size).toBe(0);
  });

  test("a start whose localStorage lost the last writes reads them from the durable copy", async () => {
    writePluginState("app", "dock.last", "/sessions/old");
    store.kept.set("agh.plugin.app.dock.last", '"/sessions/new"'); // the newer write that localStorage never committed
    store.kept.set("agh.plugin.app.dock.global", '{"v":1}');
    store.kept.set("not.ours", "x");
    await hydratePluginState();
    expect(readPluginState("app", "dock.last")).toBe("/sessions/new");
    expect(readPluginState("app", "dock.global")).toEqual({ v: 1 });
    expect(window.localStorage.getItem("not.ours")).toBeNull();
  });

  test("a durable copy that never answers does not hold the start", async () => {
    setDurableStore({ ...store, all: () => new Promise(() => undefined) });
    await hydratePluginState(20);
  });
});
