import { describe, expect, test } from "bun:test";

import { ENFORCED_CAPABILITIES, isRefusedNow, parseCapability, PluginTrust, tierRule } from "@agent-harness/kernel";

describe("native:<cap> (spec only, docs/specs/2026-12-18-plugin-native-bridge-spec.md)", () => {
  test("the scoped wire form parses", () => {
    expect(parseCapability("native:window")).toEqual({ ok: true, name: "native", scope: ["window"] });
  });

  test.each([
    [PluginTrust.Marketplace, true],
    [PluginTrust.SelfEdited, true],
    [PluginTrust.User, false],
    [PluginTrust.Bundled, false],
  ] as const)("native for %s: refused now is %p", (trust, refused) => {
    expect(isRefusedNow(tierRule("native", trust))).toBe(refused);
  });

  test("native is not enforced by any code path yet", () => {
    expect(ENFORCED_CAPABILITIES.has("native")).toBe(false);
  });
});
