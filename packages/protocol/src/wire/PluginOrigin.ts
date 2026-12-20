import { z } from "zod";


export const PluginOrigin = { Builtin: "builtin", User: "user", SystemModified: "system_modified" } as const;
export type PluginOrigin = (typeof PluginOrigin)[keyof typeof PluginOrigin];
export const PLUGIN_ORIGINS = Object.values(PluginOrigin) as [PluginOrigin, ...PluginOrigin[]];
export const PluginOriginWire = z.enum(PLUGIN_ORIGINS);

export type PluginOriginFacts =
  | { readonly kind: "installed" }
  | { readonly kind: "shipped"; readonly shippedEnabled: boolean; readonly overrideEnabled?: boolean | undefined };

export function pluginOriginOf(facts: PluginOriginFacts): PluginOrigin {
  if (facts.kind === "installed") {
    return PluginOrigin.User;
  }
  return facts.overrideEnabled !== undefined && facts.overrideEnabled !== facts.shippedEnabled ? PluginOrigin.SystemModified : PluginOrigin.Builtin;
}
