import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { LEGACY_CAPABILITIES, PluginCapability, PluginTrust, bootHarness, definePlugin, effectiveSetOf, legacyCapabilitiesWarning } from "@agent-harness/kernel";
import type { PluginCapabilityName } from "@agent-harness/kernel";

// The capability rule of docs/PLUGIN_CAPABILITIES.md: no `capabilities` field gives the legacy set (the six contribute_* names, nothing
// else); a field gives exactly the listed names. One warning per bundled plugin that has no field.

const contribute = [...LEGACY_CAPABILITIES].sort();
const rows: { name: string; capabilities: readonly string[] | undefined; expected: readonly PluginCapabilityName[] }[] = [
  { name: "absent: the six contribute_* names only", capabilities: undefined, expected: contribute },
  { name: "present: exactly the listed names", capabilities: [PluginCapability.HooksGate], expected: [PluginCapability.HooksGate] },
  { name: "present and empty: nothing", capabilities: [], expected: [] },
];

describe("effective set of a bundled plugin", () => {
  for (const { name, capabilities, expected } of rows) {
    test(name, () => {
      const set = effectiveSetOf({ pluginId: "p", plugin: capabilities === undefined ? {} : { capabilities }, trust: PluginTrust.Bundled });
      expect([...set].sort()).toEqual([...expected].sort());
      if (capabilities === undefined) {
        for (const never of [PluginCapability.TurnTools, PluginCapability.HooksObserve, PluginCapability.HooksGate]) {
          expect(set).not.toContain(never);
        }
      }
    });
  }
});

describe("the legacy warning in a booted kernel", () => {
  const project = mkdtempSync(join(tmpdir(), "kernel-capability-rule-"));
  const warnings: string[] = [];
  const original = console.warn;
  beforeAll(() => {
    console.warn = (...args: unknown[]) => {
      warnings.push(args.join(" "));
    };
  });
  afterAll(() => {
    console.warn = original;
    rmSync(project, { recursive: true, force: true });
  });

  test("one warning for the bundled plugin without the field, none for one that lists its capabilities", async () => {
    const kernel = await bootHarness({
      plugins: [
        { id: "legacy-plugin", module: "legacy-pkg" },
        { id: "explicit-plugin", module: "explicit-pkg" },
      ],
      modules: {
        "legacy-pkg": { default: definePlugin({ name: "legacy-plugin", apply() {} }) },
        "explicit-pkg": { default: definePlugin({ name: "explicit-plugin", capabilities: [], apply() {} }) },
      },
      baseUrl: pathToFileURL(`${import.meta.dir}/`).href,
      reload: { cacheDir: project },
    });
    expect(warnings.filter((line) => line === legacyCapabilitiesWarning("legacy-plugin"))).toHaveLength(1);
    expect(warnings.filter((line) => line.includes("explicit-plugin"))).toEqual([]);
    await kernel.dispose();
  }, 60_000);
});
