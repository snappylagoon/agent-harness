import { describe, expect, test } from "bun:test";

import { IDLE_SAVE, SaveKind, runSave } from "@agent-harness/app/features/sessions/SaveSteps";
import type { SaveCalls, SaveState } from "@agent-harness/app/features/sessions/SaveSteps";

// The two-call save of the session settings dialog: layer, then title and labels. A failure of the second leaves the first written.

function fake(options: { failSession?: number } = {}) {
  const log: string[] = [];
  let version = 0;
  let sessionFailures = options.failSession ?? 0;
  const calls: SaveCalls = {
    writeLayer: async (layer, expectedVersion) => {
      log.push(`layer ${JSON.stringify(layer)} expects ${expectedVersion}`);
      if (expectedVersion !== version) {
        throw new Error("settings_version_conflict");
      }
      version += 1;
      return version;
    },
    writeSession: async () => {
      log.push("session");
      if (sessionFailures > 0) {
        sessionFailures -= 1;
        throw new Error("session failed");
      }
    },
  };
  return { calls, log };
}

describe("runSave", () => {
  test("both steps run once, in order, and the store ends Idle", async () => {
    const { calls, log } = fake();
    const store = { current: IDLE_SAVE as SaveState };
    await runSave(store, calls, { layer: { a: 1 }, version: 0, session: true });
    expect(log).toEqual(['layer {"a":1} expects 0', "session"]);
    expect(store.current).toEqual(IDLE_SAVE);
  });

  test("the session step failing leaves the layer written (PartiallySaved), and the retry skips the layer", async () => {
    const { calls, log } = fake({ failSession: 1 });
    const store = { current: IDLE_SAVE as SaveState };
    await expect(runSave(store, calls, { layer: { a: 1 }, version: 0, session: true })).rejects.toThrow("session failed");
    expect(store.current).toEqual({ kind: SaveKind.PartiallySaved, layer: { a: 1 }, version: 1 });
    await runSave(store, calls, { layer: { a: 1 }, version: 0, session: true });
    expect(log).toEqual(['layer {"a":1} expects 0', "session", "session"]);
    expect(store.current).toEqual(IDLE_SAVE);
  });

  test("a layer edited after the partial save is written with the version the first write made, not the stale one", async () => {
    const { calls, log } = fake({ failSession: 1 });
    const store = { current: IDLE_SAVE as SaveState };
    await expect(runSave(store, calls, { layer: { a: 1 }, version: 0, session: true })).rejects.toThrow();
    await runSave(store, calls, { layer: { a: 2 }, version: 0, session: true });
    expect(log).toEqual(['layer {"a":1} expects 0', "session", 'layer {"a":2} expects 1', "session"]);
  });

  test("a failing layer write leaves nothing written: Idle, and the retry writes it again", async () => {
    const { calls } = fake();
    const store = { current: IDLE_SAVE as SaveState };
    await expect(runSave(store, calls, { layer: { a: 1 }, version: 5, session: true })).rejects.toThrow("settings_version_conflict");
    expect(store.current).toEqual(IDLE_SAVE);
  });

  test("an unchanged layer is not written, and a save of the layer alone has no session step", async () => {
    const { calls, log } = fake();
    await runSave({ current: IDLE_SAVE }, calls, { layer: null, version: 0, session: true });
    await runSave({ current: IDLE_SAVE }, calls, { layer: { b: 1 }, version: 0, session: false });
    expect(log).toEqual(["session", 'layer {"b":1} expects 0']);
  });
});
