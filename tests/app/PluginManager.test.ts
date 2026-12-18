import { describe, expect, test } from "bun:test";

import { filterPlugins, groupPlugins, isUserPluginOn, nativeHalfText } from "@agent-harness/app/features/settings/PluginManager";
import type { SystemPlugin, UserPlugin } from "@agent-harness/app/features/settings/PluginManager";

const system = (id: string, origin: SystemPlugin["origin"], enabled = true): SystemPlugin => ({ id, module: `m/${id}`, registries: [], version: null, status: enabled ? "mounted" : "disabled", origin, enabled, canDisable: true, trust: "bundled", capabilities: [] });
const user = (id: string, status: UserPlugin["status"]): UserPlugin => ({ id, name: id, version: "1.0.0", status, lastError: null, refusals: [], entries: [], hasModule: false, origin: "user" });

describe("groupPlugins", () => {
  test("each plugin lands in the group its origin names, by id", () => {
    const groups = groupPlugins([system("tools", "builtin"), system("skills", "system_modified", false), system("agents", "builtin")], [user("pomodoro", "active"), user("explorer", "disabled")]);
    expect(groups.yours.map((plugin) => plugin.id)).toEqual(["explorer", "pomodoro"]);
    expect(groups.changed.map((plugin) => plugin.id)).toEqual(["skills"]);
    expect(groups.builtin.map((plugin) => plugin.id)).toEqual(["agents", "tools"]);
  });

  test.each<[UserPlugin["status"], boolean]>([
    ["active", true],
    ["preview", true],
    ["disabled", false],
    ["failed", false],
  ])("a %s UI plugin has its switch on: %s", (status, on) => {
    expect(isUserPluginOn(user("p", status))).toBe(on);
  });
});

describe("filterPlugins", () => {
  const groups = groupPlugins([system("computer-tools", "builtin"), system("skills", "system_modified"), system("agents", "builtin")], [user("pomodoro", "active")]);
  const ids = (search: string): string[] => {
    const found = filterPlugins(groups, search);
    return [...found.yours, ...found.changed, ...found.builtin].map((plugin) => plugin.id);
  };

  test.each<[string, string, string[]]>([
    ["an empty search keeps everything", "", ["pomodoro", "skills", "agents", "computer-tools"]],
    ["a part of an id", "comp", ["computer-tools"]],
    ["any case", "POMO", ["pomodoro"]],
    ["every word, in any order", "tools computer", ["computer-tools"]],
    ["the module path", "m/agents", ["agents"]],
    ["the origin", "system_modified", ["skills"]],
    ["nothing matches", "zzz", []],
  ])("%s", (_name, search, expected) => {
    expect(ids(search)).toEqual(expected);
  });
});

test.each([
  ["none", { enabled: true }, null],
  ["off", { enabled: false, native: { kind: "computer", available: false, reason: "no_controller" } }, null],
  ["ready", { enabled: true, native: { kind: "computer", available: true } }, "Its native part is ready."],
  ["waiting", { enabled: true, native: { kind: "browser", available: false, reason: "no_controller" } }, "It waits for the desktop app to connect its native part. Open the desktop app and reload."],
  ["not Windows", { enabled: true, native: { kind: "computer", available: false, reason: "os" } }, "It needs Windows for its native part."],
  ["elevated", { enabled: true, native: { kind: "computer", available: false, reason: "elevated_host" } }, "It cannot run while the host has administrator rights."],
] as const)("nativeHalfText: %s", (_name, plugin, text) => expect(nativeHalfText(plugin as never)).toBe(text));
