import { describe, expect, test } from "bun:test";

import { capabilityStateWords, capabilityWords, communityViews, coreCategories, coreSwitch, isChanged, isUserPluginOn, mergePlugins, nativeHalfText } from "@agent-harness/app/features/settings/PluginManager";
import type { CommunityPlugin, CorePlugin, SystemPlugin, UserPlugin } from "@agent-harness/app/features/settings/PluginManager";

const system = (id: string, over: Partial<SystemPlugin> = {}): SystemPlugin => ({ id, module: `m/${id}`, registries: [], version: null, status: "mounted", origin: "builtin", enabled: true, canDisable: true, trust: "bundled", kind: "core", title: id, description: "", category: "other", author: null, repo: null, experimental: false, capabilities: [], ...over });
const community = (id: string, trust: SystemPlugin["trust"], over: Partial<SystemPlugin> = {}): SystemPlugin => system(id, { kind: "community", trust, ...over });
const user = (id: string, status: UserPlugin["status"] = "active", origin: UserPlugin["origin"] = "user"): UserPlugin => ({ id, name: `Name ${id}`, version: "1.0.0", status, lastError: null, refusals: [], entries: [], hasModule: false, origin });
const none = new Set<string>();
const ids = (rows: readonly { id: string }[]): string[] => rows.map((row) => row.id);

describe("mergePlugins", () => {
  test("splits by kind and sorts by title, then id", () => {
    const merged = mergePlugins([system("b", { title: "Alpha" }), system("a", { title: "Alpha" }), system("c", { title: "Zed" }), community("m", "marketplace")], [], { settingsIds: none });
    expect(ids(merged.core)).toEqual(["a", "b", "c"]);
    expect(ids(merged.community)).toEqual(["m"]);
  });

  test("a community row merges with the UI row of the same id", () => {
    const merged = mergePlugins([community("m", "marketplace", { author: "Ana", capabilities: [{ capability: "network:x.io", state: "requested", enforced: false, needsSecond: false }] })], [{ ...user("m", "failed"), lastError: "boom" }], { settingsIds: none });
    expect(merged.community).toHaveLength(1);
    expect(merged.community[0]).toMatchObject({ trust: "marketplace", author: "Ana", name: "Name m", lastError: "boom", origin: "user" });
  });

  test("a UI plugin with no engine row is Yours; a builtin UI plugin is not listed", () => {
    const merged = mergePlugins([], [user("mine", "preview"), user("shipped", "active", "builtin")], { settingsIds: none });
    expect(ids(merged.community)).toEqual(["mine"]);
    expect(merged.community[0]).toMatchObject({ trust: "user", enabled: true, title: "Name mine" });
  });

  test("hasSettings follows the settings ids", () => {
    const merged = mergePlugins([system("a"), system("b")], [], { settingsIds: new Set(["b"]) });
    expect(merged.core.map((plugin) => plugin.hasSettings)).toEqual([false, true]);
  });

  test.each<[UserPlugin["status"], boolean]>([["active", true], ["preview", true], ["disabled", false], ["failed", false]])("a %s UI plugin has its switch on: %s", (status, on) => {
    expect(isUserPluginOn(user("p", status))).toBe(on);
  });
});

describe("communityViews", () => {
  const rows = (): CommunityPlugin[] => mergePlugins([community("i", "marketplace"), community("s", "self_edited"), community("u", "user", { title: "Pomodoro" })], [user("p")], { settingsIds: none }).community;

  test("Installed is marketplace; Yours is user and self-edited", () => {
    const views = communityViews(rows(), "");
    expect(ids(views.installed)).toEqual(["i"]);
    expect(ids(views.yours).sort()).toEqual(["p", "s", "u"]);
  });

  test("the search cuts both views", () => {
    const views = communityViews(rows(), "pomodoro");
    expect(ids(views.installed)).toEqual([]);
    expect(ids(views.yours)).toEqual(["u"]);
  });
});

describe("coreCategories", () => {
  const core = (): CorePlugin[] => mergePlugins([system("t", { category: "data", title: "Tables" }), system("c", { category: "computer", title: "Computer tools", description: "Click and type" }), system("o"), system("v", { category: "voice" })], [], { settingsIds: none }).core;

  test("groups follow the fixed order and empty groups are left out", () => {
    expect(coreCategories(core(), "").map((group) => group.category)).toEqual(["computer", "voice", "data", "other"]);
  });

  test.each<[string, string, string[]]>([
    ["the title", "tables", ["t"]],
    ["the description, any case", "CLICK", ["c"]],
    ["the category", "voice", ["v"]],
    ["the module", "m/o", ["o"]],
    ["every word", "computer tools", ["c"]],
    ["no match", "zzz", []],
  ])("search by %s", (_name, search, expected) => {
    expect(coreCategories(core(), search).flatMap((group) => ids(group.plugins))).toEqual(expected);
  });
});

describe("coreSwitch and isChanged", () => {
  const plugin = (over: Partial<SystemPlugin>): CorePlugin => mergePlugins([system("x", over)], [], { settingsIds: none }).core[0] as CorePlugin;

  test.each<[string, Partial<SystemPlugin>, string]>([
    ["on", {}, "on"],
    ["off", { enabled: false }, "off"],
    ["locked even when on", { canDisable: false }, "locked"],
  ])("%s", (_name, over, expected) => {
    expect(coreSwitch(plugin(over))).toBe(expected as ReturnType<typeof coreSwitch>);
  });

  test("changed follows system_modified", () => {
    expect(isChanged(plugin({ origin: "system_modified" }))).toBe(true);
    expect(isChanged(plugin({}))).toBe(false);
  });
});

describe("capabilityWords", () => {
  const known = ["contribute_tools", "contribute_skills", "contribute_agents", "contribute_commands", "contribute_ui", "contribute_prompts", "hooks_observe", "hooks_gate", "turn_tools", "delegate_options", "data", "files", "vectors", "events_publish", "events_subscribe", "native", "network", "fs", "secrets", "browser_automation", "computer_automation", "mcp_servers", "replace_prompt", "replace_seam"];

  test.each(known)("%s has plain words, not the wire string", (name) => {
    const words = capabilityWords(name);
    expect(words).not.toContain("_");
    expect(words).not.toBe(capabilityWords("nope"));
  });

  test.each<[string, string]>([
    ["data:notes", 'Keep its own data in "notes".'],
    ["network:api.io", "Connect to api.io."],
    ["fs:/work:read", "Read files in /work."],
    ["fs:/work:write", "Read and write files in /work."],
    ["events_subscribe:plugin_events", "Listen to events: plugin_events."],
    ["replace_seam:storage", "Replace a core part of the host: storage."],
  ])("scoped %s", (wire, expected) => {
    expect(capabilityWords(wire)).toBe(expected);
  });

  test("an unknown capability gets the safe sentence", () => {
    expect(capabilityWords("teleport")).toBe("Asks for a permission this app does not know.");
  });

  test("state words", () => {
    expect(capabilityStateWords("requested")).toBe("Waiting for your approval");
    expect(capabilityStateWords("refused")).toBe("Not allowed for this kind of plugin");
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
