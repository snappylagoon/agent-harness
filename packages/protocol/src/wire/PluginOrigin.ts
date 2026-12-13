import { z } from "zod";

// Where a plugin comes from, as the plugin manager groups it (docs/specs/PLUGINS_MANAGER_PLAN.md): the one home of the three words and of the rule that
// tells them apart, shared by the host (`plugins.list`, `ui.plugins.list`) and every client.

/** `builtin` ships with the app and is as shipped; `user` was made or installed by the person or an agent; `system_modified` ships with the app and the person overrode it. */
export const PluginOrigin = { Builtin: "builtin", User: "user", SystemModified: "system_modified" } as const;
export type PluginOrigin = (typeof PluginOrigin)[keyof typeof PluginOrigin];
export const PLUGIN_ORIGINS = Object.values(PluginOrigin) as [PluginOrigin, ...PluginOrigin[]];
export const PluginOriginWire = z.enum(PLUGIN_ORIGINS);

/** What the rule needs to know about a plugin: whether it is the person's own, and (for a shipped one) the shipped and the overriding `enabled`. */
export type PluginOriginFacts =
  | { readonly kind: "installed" }
  | { readonly kind: "shipped"; readonly shippedEnabled: boolean; readonly overrideEnabled?: boolean | undefined };

/** The origin of a plugin. An override equal to the shipped value changes nothing, so it does not make a plugin modified. */
export function pluginOriginOf(facts: PluginOriginFacts): PluginOrigin {
  if (facts.kind === "installed") {
    return PluginOrigin.User;
  }
  return facts.overrideEnabled !== undefined && facts.overrideEnabled !== facts.shippedEnabled ? PluginOrigin.SystemModified : PluginOrigin.Builtin;
}
