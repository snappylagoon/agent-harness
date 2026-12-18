import { beforeEach, describe, expect, test } from "bun:test";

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
