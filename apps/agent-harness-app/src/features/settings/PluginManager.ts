import type { MethodResult } from "@agent-harness/client-sdk";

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
