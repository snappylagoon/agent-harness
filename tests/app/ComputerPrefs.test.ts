import { beforeEach, describe, expect, test } from "bun:test";
import type { AgentClient } from "@agent-harness/client-sdk";
import { createConsentSync } from "@agent-harness/app/features/computer/ConsentSync";

import { COMPUTER_PREFS_KEY, DEFAULT_COMPUTER_PREFS, currentComputerPrefs, parseComputerPrefs, resetComputerPrefs, setComputerPrefs } from "@agent-harness/app/features/computer/ComputerPrefs";

beforeEach(resetComputerPrefs);

describe("parseComputerPrefs", () => {
  test.each([
    ["nothing stored", null],
    ["junk", "{nope"],
    ["not an object", "7"],
    ["wrong type", JSON.stringify({ screenshotsToModel: "yes" })],
  ])("%s reads as the default (screenshots off)", (_name, raw) => {
    expect(parseComputerPrefs(raw)).toEqual(DEFAULT_COMPUTER_PREFS);
    expect(DEFAULT_COMPUTER_PREFS.screenshotsToModel).toBe(false);
  });
  test("a stored true reads as true", () => expect(parseComputerPrefs(JSON.stringify({ screenshotsToModel: true })).screenshotsToModel).toBe(true));
});

describe("setComputerPrefs", () => {
  test("keeps the choice in the store and in memory", () => {
    const written = new Map<string, string>();
    setComputerPrefs({ screenshotsToModel: true }, { getItem: (k) => written.get(k) ?? null, setItem: (k, v) => void written.set(k, v) });
    expect(JSON.parse(written.get(COMPUTER_PREFS_KEY)!)).toEqual({ screenshotsToModel: true });
    expect(currentComputerPrefs().screenshotsToModel).toBe(true);
  });
  test("a store that refuses leaves the choice for this window", () => {
    setComputerPrefs({ screenshotsToModel: true }, { getItem: () => null, setItem: () => { throw new Error("full"); } });
    expect(currentComputerPrefs().screenshotsToModel).toBe(true);
  });
});

describe("createConsentSync", () => {
  function sync(fail = false) {
    const sent: unknown[] = [];
    const client = { computer: { consent: { screenshots: async (p: unknown) => { sent.push(p); if (fail) throw new Error("offline"); return {}; } } } } as unknown as AgentClient;
    return { sent, sync: createConsentSync(client) };
  }
  test("sends the flag when the controller binds, off by default", async () => {
    const w = sync();
    await w.sync.bound();
    expect(w.sent).toEqual([{ enabled: false }]);
    w.sync.stop();
  });
  test("sends every change while bound and nothing before the bind or after the unbind", async () => {
    const w = sync();
    setComputerPrefs({ screenshotsToModel: true }, null);
    expect(w.sent).toEqual([]);
    await w.sync.bound();
    setComputerPrefs({ screenshotsToModel: false }, null);
    w.sync.unbound();
    setComputerPrefs({ screenshotsToModel: true }, null);
    expect(w.sent).toEqual([{ enabled: true }, { enabled: false }]);
    await w.sync.bound();
    expect(w.sent.at(-1)).toEqual({ enabled: true });
    w.sync.stop();
  });
  test("a failed call is swallowed and retried at the next bind", async () => {
    const w = sync(true);
    await w.sync.bound();
    await w.sync.bound();
    expect(w.sent).toHaveLength(2);
    w.sync.stop();
  });
});
