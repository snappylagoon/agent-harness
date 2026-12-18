import type { MethodResult } from "@agent-harness/client-sdk";
import { matchesSearch } from "./Collection";

// The pure part of the plugin manager on the Extensions tab (docs/specs/PLUGINS_MANAGER_PLAN.md): the two lists the host serves (`plugins.list`, the shipped
// engine rows, and `ui.plugins.list`, the installed UI plugins) become three groups by the `origin` the host stamped on each row. The host decides the
// origin (`pluginOriginOf` of the protocol); the app only groups.

export type SystemPlugin = MethodResult<"plugins.list">["items"][number];
export type UserPlugin = MethodResult<"ui.plugins.list">["items"][number];
export type PluginOrigin = SystemPlugin["origin"] | UserPlugin["origin"];

export type ManagedGroups = {
  /** The person's or an agent's own: installed UI plugins. */
  readonly yours: readonly UserPlugin[];
  /** Shipped rows the person switched against what ships. */
  readonly changed: readonly SystemPlugin[];
  /** Shipped rows as shipped. */
  readonly builtin: readonly SystemPlugin[];
};

const byId = <T extends { readonly id: string }>(rows: readonly T[]): T[] => [...rows].sort((left, right) => left.id.localeCompare(right.id));

export function groupPlugins(system: readonly SystemPlugin[], installed: readonly UserPlugin[]): ManagedGroups {
  return {
    yours: byId(installed),
    changed: byId(system.filter((plugin) => plugin.origin === "system_modified")),
    builtin: byId(system.filter((plugin) => plugin.origin !== "system_modified")),
  };
}

/** Whether a UI plugin is serving (or being previewed): its switch is on. A failed or disabled one is off. */
export const isUserPluginOn = (plugin: UserPlugin): boolean => plugin.status === "active" || plugin.status === "preview";

/** What the person did to a changed system plugin, in words: it ships the other way round. */
export const changeNote = (plugin: SystemPlugin): string => (plugin.enabled ? "Shipped off; you turned it on." : "Shipped on; you turned it off.");

/** The words a search looks in for a plugin of the person: its id, name, origin, status and the ids of its entries. */
export const userPluginTexts = (plugin: UserPlugin): readonly string[] => [plugin.id, plugin.name, plugin.origin, plugin.status, ...plugin.entries.map((entry) => entry.id)];

/** The words a search looks in for a shipped plugin: its id, module, origin, status and the registries it fills. */
export const systemPluginTexts = (plugin: SystemPlugin): readonly string[] => [plugin.id, plugin.module, plugin.origin, plugin.status, ...plugin.registries];

/** The three groups cut to what the search matches (every word of it, in any order, any case). An empty search keeps everything. */
export function filterPlugins(groups: ManagedGroups, search: string): ManagedGroups {
  return {
    yours: groups.yours.filter((plugin) => matchesSearch(search, ...userPluginTexts(plugin))),
    changed: groups.changed.filter((plugin) => matchesSearch(search, ...systemPluginTexts(plugin))),
    builtin: groups.builtin.filter((plugin) => matchesSearch(search, ...systemPluginTexts(plugin))),
  };
}

/** The line a row shows about the native half of a plugin (browser or computer): nothing for a plugin with none or one that is off, "Native part ready." or what it waits for. */
export function nativeHalfText(plugin: Pick<SystemPlugin, "enabled" | "native">): string | null {
  const half = plugin.native;
  if (half === undefined || !plugin.enabled) return null;
  if (half.available) return "Its native part is ready.";
  switch (half.reason) {
    case "os": return "It needs Windows for its native part.";
    case "elevated_host": return "It cannot run while the host has administrator rights.";
    default: return "It waits for the desktop app to connect its native part. Open the desktop app and reload.";
  }
}
