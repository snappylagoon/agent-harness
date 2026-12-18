import { z } from "zod";

// The kind and the category of a plugin, as `plugins.list` shows them. The protocol imports nothing from the workspace, so the words are
// mirrored here from the kernel (`PluginKind`, `PluginCategory`); tests/protocol/PluginKind.test.ts keeps both copies equal.

/** `core` ships with the host; `community` does not. The host derives it from the trust tier. */
export const PluginKindWire = { Core: "core", Community: "community" } as const;
export type PluginKindWire = (typeof PluginKindWire)[keyof typeof PluginKindWire];
export const PLUGIN_KINDS = Object.values(PluginKindWire) as [PluginKindWire, ...PluginKindWire[]];
export const PluginKindSchema = z.enum(PLUGIN_KINDS);

export const PluginCategoryWire = {
  Browser: "browser",
  Computer: "computer",
  Voice: "voice",
  Review: "review",
  Data: "data",
  Models: "models",
  Integration: "integration",
  Other: "other",
} as const;
export type PluginCategoryWire = (typeof PluginCategoryWire)[keyof typeof PluginCategoryWire];
export const PLUGIN_CATEGORIES = Object.values(PluginCategoryWire) as [PluginCategoryWire, ...PluginCategoryWire[]];
export const PluginCategorySchema = z.enum(PLUGIN_CATEGORIES);
