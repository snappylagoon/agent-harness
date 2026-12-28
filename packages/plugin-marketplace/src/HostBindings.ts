import type { MarketplaceHostBindings } from "@agent-harness/plugin-sdk";
export type { MarketplaceHostBindings } from "@agent-harness/plugin-sdk";

export const marketplaceHostBindingNames = [
  "HARNESS_NAME", "MANIFEST_FILE", "PluginCategory",
  "AGENT_FILE_SUFFIX", "UserPromptRefused", "agentEntryOf", "bundleServerSpec",
  "registerSkill", "skillShell", "parseUserPromptFile", "userPromptPaths",
  "readSkillFolder", "skillFolders", "newId", "parsePluginManifest",
] as const satisfies readonly (keyof MarketplaceHostBindings)[];

let bindings: Readonly<MarketplaceHostBindings> | undefined;

// A live string export, populated only after complete host validation.
export let PROJECT_STATE_FOLDER: string;

/** Capture a complete host atomically. Invalid replacements retain the prior host. */
export function configureMarketplaceBindings(next: Readonly<MarketplaceHostBindings>): void {
  const captured = Object.fromEntries(marketplaceHostBindingNames.map((name) => [name, next?.[name]]));
  for (const name of marketplaceHostBindingNames) {
    const value = captured[name];
    const valid = name === "HARNESS_NAME" ? value === "agent-harness"
      : name === "MANIFEST_FILE" ? value === "plugin.json"
      : name === "AGENT_FILE_SUFFIX" ? value === ".agent.yaml"
      : name === "PluginCategory"
        ? value !== null && typeof value === "object" &&
          ["Browser", "Computer", "Voice", "Review", "Data", "Models", "Integration", "Other"]
            .every((key) => (value as Record<string, unknown>)[key] === key.toLowerCase())
      : name === "UserPromptRefused"
        ? typeof value === "function" && value.prototype instanceof Error
        : typeof value === "function";
    if (!valid) throw new TypeError(`marketplace: host binding '${name}' has an invalid shape`);
  }
  bindings = Object.freeze(captured) as unknown as Readonly<MarketplaceHostBindings>;
  PROJECT_STATE_FOLDER = '.' + bindings.HARNESS_NAME;
}

export function getMarketplaceBindings(): Readonly<MarketplaceHostBindings> {
  if (bindings === undefined) throw new Error("marketplace: configureMarketplaceBindings must be called by the host before using host helpers");
  return bindings;
}

export function agentEntryOf(...args: Parameters<MarketplaceHostBindings["agentEntryOf"]>): ReturnType<MarketplaceHostBindings["agentEntryOf"]> {
  return getMarketplaceBindings().agentEntryOf(...args);
}

export function bundleServerSpec(...args: Parameters<MarketplaceHostBindings["bundleServerSpec"]>): ReturnType<MarketplaceHostBindings["bundleServerSpec"]> {
  return getMarketplaceBindings().bundleServerSpec(...args);
}

export function registerSkill(...args: Parameters<MarketplaceHostBindings["registerSkill"]>): ReturnType<MarketplaceHostBindings["registerSkill"]> {
  return getMarketplaceBindings().registerSkill(...args);
}

export function skillShell(...args: Parameters<MarketplaceHostBindings["skillShell"]>): ReturnType<MarketplaceHostBindings["skillShell"]> {
  return getMarketplaceBindings().skillShell(...args);
}

export function parseUserPromptFile(...args: Parameters<MarketplaceHostBindings["parseUserPromptFile"]>): ReturnType<MarketplaceHostBindings["parseUserPromptFile"]> {
  return getMarketplaceBindings().parseUserPromptFile(...args);
}

export function userPromptPaths(...args: Parameters<MarketplaceHostBindings["userPromptPaths"]>): ReturnType<MarketplaceHostBindings["userPromptPaths"]> {
  return getMarketplaceBindings().userPromptPaths(...args);
}

export function readSkillFolder(...args: Parameters<MarketplaceHostBindings["readSkillFolder"]>): ReturnType<MarketplaceHostBindings["readSkillFolder"]> {
  return getMarketplaceBindings().readSkillFolder(...args);
}

export function skillFolders(...args: Parameters<MarketplaceHostBindings["skillFolders"]>): ReturnType<MarketplaceHostBindings["skillFolders"]> {
  return getMarketplaceBindings().skillFolders(...args);
}

export function newId(...args: Parameters<MarketplaceHostBindings["newId"]>): ReturnType<MarketplaceHostBindings["newId"]> {
  return getMarketplaceBindings().newId(...args);
}

export function parsePluginManifest(...args: Parameters<MarketplaceHostBindings["parsePluginManifest"]>): ReturnType<MarketplaceHostBindings["parsePluginManifest"]> {
  return getMarketplaceBindings().parsePluginManifest(...args);
}
