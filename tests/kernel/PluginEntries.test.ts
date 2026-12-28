import { describe, expect, test } from "bun:test";

import {
  EntrySelectionCode,
  hostVersionSatisfies,
  ManifestErrorCode,
  parsePluginManifest,
  selectPluginEntry,
} from "@agent-harness/kernel";
import type { PluginManifest } from "@agent-harness/kernel";

const minimal = { id: "clock", title: "Clock", description: "Tells the time.", version: "1.0.0" };

const multi = {
  ...minimal,
  entries: {
    System: { name: "clock-system" },
    Manual: { name: "clock-manual", capabilities: ["contribute_tools"], min_host_version: "2.0.0" },
  },
};

const manifest = (over: Record<string, unknown> = {}): PluginManifest => {
  const parsed = parsePluginManifest({ ...multi, ...over });
  if (!parsed.ok) throw new Error(parsed.errors.map((error) => error.message).join("; "));
  return parsed.manifest;
};

describe("parsePluginManifest entries", () => {
  test("camelCase runtime names leave package identity strict", () => {
    const entries = { TraceStore: { name: "traceStore" } };
    expect(parsePluginManifest({ ...minimal, entries }).ok).toBe(true);
    expect(parsePluginManifest({ ...minimal, entries, id: "traceStore" }).ok).toBe(false);
  });

  test("a legacy manifest has no entries", () => {
    const parsed = parsePluginManifest(minimal);
    expect(parsed.ok && parsed.manifest.entries).toBeUndefined();
  });

  test("entries map entry names to code names and default capabilities", () => {
    const parsed = parsePluginManifest(multi);
    expect(parsed).toEqual({
      ok: true,
      manifest: {
        ...minimal,
        category: "other",
        experimental: false,
        capabilities: [],
        entries: {
          System: { name: "clock-system", capabilities: [] },
          Manual: { name: "clock-manual", capabilities: ["contribute_tools"], minHostVersion: "2.0.0" },
        },
      },
    });
  });

  test.each([
    ["entries not an object", { entries: [] }, ManifestErrorCode.BadEntry],
    ["an entry that is not an object", { entries: { System: "clock-system" } }, ManifestErrorCode.BadEntry],
    ["an empty entry name", { entries: { "": { name: "clock-system" } } }, ManifestErrorCode.BadEntry],
    ["a missing entry name", { entries: { System: {} } }, ManifestErrorCode.MissingField],
    ["an entry name of the wrong type", { entries: { System: { name: 3 } } }, ManifestErrorCode.WrongType],
    ["an entry name that is not kebab-case", { entries: { System: { name: "Clock_System" } } }, ManifestErrorCode.BadId],
    ["an unknown capability in an entry", { entries: { System: { name: "clock-system", capabilities: ["nope"] } } }, ManifestErrorCode.BadCapability],
    ["an unknown field in an entry", { entries: { System: { name: "clock-system", color: "red" } } }, ManifestErrorCode.UnknownField],
    ["a bad min_host_version type", { entries: { System: { name: "clock-system", min_host_version: 3 } } }, ManifestErrorCode.WrongType],
  ])("%s gives %s", (_name, over, code) => {
    const parsed = parsePluginManifest({ ...minimal, ...over });
    expect(parsed.ok ? [] : parsed.errors.map((error) => error.code)).toContain(code);
  });
});

describe("selectPluginEntry", () => {
  test.each(["System", "Manual"])("%s respects the package minimum", (key) => {
    expect(selectPluginEntry(manifest({ min_host_version: "3.0.0" }), key, "2.1.0")).toMatchObject({ ok: false, code: EntrySelectionCode.HostTooOld });
  });

  test("a named entry resolves its code name and capabilities", () => {
    expect(selectPluginEntry(manifest(), "System", "1.0.0")).toEqual({ ok: true, name: "clock-system", capabilities: [] });
  });

  test("a named entry carries its own minHostVersion", () => {
    expect(selectPluginEntry(manifest(), "Manual", "2.1.0")).toEqual({ ok: true, name: "clock-manual", capabilities: ["contribute_tools"], minHostVersion: "2.0.0" });
  });

  test("an unknown entry name is refused", () => {
    expect(selectPluginEntry(manifest(), "Nope", "1.0.0")).toEqual({
      ok: false,
      code: EntrySelectionCode.UnknownEntry,
      message: 'the plugin has no entry named "Nope"',
    });
  });

  test("a host older than the entry minimum is refused", () => {
    const selected = selectPluginEntry(manifest(), "Manual", "1.9.9");
    expect(selected.ok).toBe(false);
    if (!selected.ok) {
      expect(selected.code).toBe(EntrySelectionCode.HostTooOld);
      expect(selected.message).toContain("needs host 2.0.0 or newer");
    }
  });

  test("a legacy single entry resolves by its id", () => {
    const legacy = manifest({ entries: undefined, min_host_version: "1.5.0" });
    expect(selectPluginEntry(legacy, "clock", "1.6.0")).toEqual({ ok: true, name: "clock", capabilities: [], minHostVersion: "1.5.0" });
  });

  test("a legacy single entry refuses a name other than its id", () => {
    const legacy = manifest({ entries: undefined });
    expect(selectPluginEntry(legacy, "System", "1.6.0")).toEqual({
      ok: false,
      code: EntrySelectionCode.UnknownEntry,
      message: 'the plugin has no entry named "System"',
    });
  });

  test("a legacy single entry honours its minHostVersion", () => {
    const legacy = manifest({ entries: undefined, min_host_version: "1.5.0" });
    const selected = selectPluginEntry(legacy, "clock", "1.4.0");
    expect(selected.ok).toBe(false);
    if (!selected.ok) expect(selected.code).toBe(EntrySelectionCode.HostTooOld);
  });
});

describe("hostVersionSatisfies", () => {
  test.each([
    ["1.0.0", "1.0.0", true],
    ["1.0.1", "1.0.0", true],
    ["2.0.0", "1.9.9", true],
    ["1.10.0", "1.9.0", true],
    ["1.9", "1.9.0", true],
    ["1.0.0", "1.0.1", false],
    ["1.0.0", "garbage", false],
    ["garbage", "1.0.0", false],
    ["invalid1.2.3", "1.0.0", false],
  ] as const)("host %p vs min %p is satisfied: %p", (host, min, expected) => {
    expect(hostVersionSatisfies(host, min)).toBe(expected);
  });
});
