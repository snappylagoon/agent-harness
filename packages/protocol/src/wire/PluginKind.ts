import { z } from "zod";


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
