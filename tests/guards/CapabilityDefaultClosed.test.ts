import { describe, expect, test } from "bun:test";

import { PluginCapability, PluginTrust, effectiveSetOf } from "@agent-harness/kernel";

// Default closed: a plugin with no grant gets no elevated capability (docs/PLUGIN_CAPABILITIES.md). Behavioural: no source scan.

const everything = Object.values(PluginCapability).map((name) => (name === PluginCapability.Data || name === PluginCapability.Secrets || name === PluginCapability.EventsSubscribe || name === PluginCapability.Native || name === PluginCapability.Network || name === PluginCapability.ReplaceSeam ? `${name}:x` : name === PluginCapability.Fs ? `${name}:/x:read` : name));

describe("default closed", () => {
  test("a user plugin that declares everything but has no grant has an empty effective set", () => {
    expect(effectiveSetOf({ pluginId: "p", plugin: { capabilities: everything }, trust: PluginTrust.User })).toEqual([]);
  });

  test("a grant source that knows nothing leaves every non-bundled tier empty", () => {
    const grants = { get: () => null };
    for (const trust of [PluginTrust.User, PluginTrust.Marketplace, PluginTrust.SelfEdited]) {
      expect(effectiveSetOf({ pluginId: "p", plugin: { capabilities: everything }, trust, grants })).toEqual([]);
    }
  });

  test("a plugin with no capabilities and no grant has nothing, whatever it registers", () => {
    expect(effectiveSetOf({ pluginId: "p", plugin: {}, trust: PluginTrust.User })).toEqual([]);
  });
});
