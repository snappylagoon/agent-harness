import { describe, expect, test } from "bun:test";

import { PluginOrigin, pluginOriginOf } from "@agent-harness/protocol/wire";
import type { PluginOriginFacts } from "@agent-harness/protocol/wire";

// The three origins of the plugin manager (docs/specs/PLUGINS_MANAGER_PLAN.md): one rule, shared by the host and the clients.
describe("pluginOriginOf", () => {
  test.each<[string, PluginOriginFacts, PluginOrigin]>([
    ["an installed UI plugin is the person's", { kind: "installed" }, PluginOrigin.User],
    ["a shipped row with no override is built in", { kind: "shipped", shippedEnabled: true }, PluginOrigin.Builtin],
    ["a shipped row turned off against what ships is modified", { kind: "shipped", shippedEnabled: true, overrideEnabled: false }, PluginOrigin.SystemModified],
    ["a shipped-off row turned on is modified", { kind: "shipped", shippedEnabled: false, overrideEnabled: true }, PluginOrigin.SystemModified],
    ["an override equal to what ships changes nothing", { kind: "shipped", shippedEnabled: true, overrideEnabled: true }, PluginOrigin.Builtin],
  ])("%s", (_name, facts, expected) => {
    expect(pluginOriginOf(facts)).toBe(expected);
  });
});
