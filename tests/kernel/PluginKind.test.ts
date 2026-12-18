import { describe, expect, test } from "bun:test";

import { PluginKind, PluginTrust, pluginKind } from "@agent-harness/kernel";

describe("pluginKind", () => {
  test.each([
    [PluginTrust.Bundled, PluginKind.Core],
    [PluginTrust.User, PluginKind.Community],
    [PluginTrust.Marketplace, PluginKind.Community],
    [PluginTrust.SelfEdited, PluginKind.Community],
  ] as const)("trust %s gives kind %s", (trust, kind) => {
    expect(pluginKind(trust)).toBe(kind);
  });
});
