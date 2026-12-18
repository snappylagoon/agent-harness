import { describe, expect, test } from "bun:test";

import { groupPlugins, isUserPluginOn } from "@agent-harness/app/features/settings/PluginManager";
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
