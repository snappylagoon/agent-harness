import type { MethodResult } from "@agent-harness/client-sdk";
import { matchesSearch } from "./Collection";

// The pure part of the plugin manager (docs/specs/2026-12-18-core-community-plugins-plan.md, section 5.4). The host serves two lists: `plugins.list` (the
// engine rows) and `ui.plugins.list` (the installed UI plugins). This file merges them into one row type, split by `kind`: core plugins ship with the
// host, community plugins do not. The host derives `kind` from the trust tier; the app only reads it.

export type SystemPlugin = MethodResult<"plugins.list">["items"][number];
export type UserPlugin = MethodResult<"ui.plugins.list">["items"][number];
export type PluginOrigin = SystemPlugin["origin"] | UserPlugin["origin"];
export type PluginCategory = SystemPlugin["category"];
export type PluginTrust = SystemPlugin["trust"];
export type PluginCapabilityRow = SystemPlugin["capabilities"][number];
export type CapabilityState = PluginCapabilityRow["state"];

const Kind = { Core: "core", Community: "community" } as const;

/** A core plugin: one `plugins.list` row. */
export type CorePlugin = {
  readonly kind: typeof Kind.Core;
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly category: PluginCategory;
  readonly enabled: boolean;
  readonly canDisable: boolean;
  readonly experimental: boolean;
  /** The person switched it against what ships. */
  readonly changed: boolean;
  readonly status: SystemPlugin["status"];
  readonly module: string;
  readonly registries: readonly string[];
  readonly data: SystemPlugin["data"];
  /** Whether the plugin adds a tab to Settings. */
  readonly hasSettings: boolean;
  /** The native half it needs and whether it is available now; absent when it has none. */
  readonly native: SystemPlugin["native"];
};

/** A community plugin: a `plugins.list` row of kind community and/or a `ui.plugins.list` row, merged by id. */
export type CommunityPlugin = {
  readonly kind: typeof Kind.Community;
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly category: PluginCategory;
  /** Never `bundled`. `user` and `self_edited` are Yours; `marketplace` is Installed. */
  readonly trust: Exclude<PluginTrust, "bundled">;
  readonly author: string | null;
  readonly repo: string | null;
  readonly version: string | null;
  readonly experimental: boolean;
  readonly capabilities: readonly PluginCapabilityRow[];
  /** The engine status; null when only the UI list names the plugin. */
  readonly status: SystemPlugin["status"] | UserPlugin["status"];
  readonly enabled: boolean;
  readonly hasSettings: boolean;
  // The fields of the UI plugin, when `ui.plugins.list` has a row for this id.
  readonly name: string | null;
  readonly entries: UserPlugin["entries"];
  readonly lastError: string | null;
  readonly refusals: UserPlugin["refusals"];
  readonly origin: PluginOrigin | null;
};

export type ManagedPlugin = CorePlugin | CommunityPlugin;

/** Whether a UI plugin is serving (or being previewed): its switch is on. A failed or disabled one is off. */
export const isUserPluginOn = (plugin: UserPlugin): boolean => plugin.status === "active" || plugin.status === "preview";

const byTitle = <T extends { readonly title: string; readonly id: string }>(rows: readonly T[]): T[] =>
  [...rows].sort((left, right) => left.title.localeCompare(right.title) || left.id.localeCompare(right.id));

const toCore = (row: SystemPlugin, settingsIds: ReadonlySet<string>): CorePlugin => ({
  kind: Kind.Core,
  id: row.id,
  title: row.title,
  description: row.description,
  category: row.category,
  enabled: row.enabled,
  canDisable: row.canDisable,
  experimental: row.experimental,
  changed: row.origin === "system_modified",
  status: row.status,
  module: row.module,
  registries: row.registries,
  data: row.data,
  hasSettings: settingsIds.has(row.id),
  native: row.native,
});

const toCommunity = (row: SystemPlugin | undefined, ui: UserPlugin | undefined, settingsIds: ReadonlySet<string>): CommunityPlugin => {
  // A UI plugin without an engine row was made or installed by the person or an agent: it is Yours.
  const trust = row === undefined || row.trust === "bundled" ? "user" : row.trust;
  const id = (row?.id ?? ui?.id) as string;
  return {
    kind: Kind.Community,
    id,
    title: row?.title ?? ui?.name ?? id,
    description: row?.description ?? "",
    category: row?.category ?? "other",
    trust,
    author: row?.author ?? null,
    repo: row?.repo ?? null,
    version: row?.version ?? ui?.version ?? null,
    experimental: row?.experimental ?? false,
    capabilities: row?.capabilities ?? [],
    status: row?.status ?? (ui as UserPlugin).status,
    enabled: row === undefined ? isUserPluginOn(ui as UserPlugin) : row.enabled,
    hasSettings: settingsIds.has(id),
    name: ui?.name ?? null,
    entries: ui?.entries ?? [],
    lastError: ui?.lastError ?? null,
    refusals: ui?.refusals ?? [],
    origin: ui?.origin ?? null,
  };
};

/** Merge the two lists by id and split them by kind. Each side is sorted by title, then id. */
export function mergePlugins(system: readonly SystemPlugin[], ui: readonly UserPlugin[], opts: { readonly settingsIds: ReadonlySet<string> }): { readonly core: CorePlugin[]; readonly community: CommunityPlugin[] } {
  const { settingsIds } = opts;
  const uiById = new Map(ui.map((plugin) => [plugin.id, plugin]));
  const core: CorePlugin[] = [];
  const community: CommunityPlugin[] = [];
  const seen = new Set<string>();
  for (const row of system) {
    if (row.kind === Kind.Core) {
      core.push(toCore(row, settingsIds));
    } else {
      community.push(toCommunity(row, uiById.get(row.id), settingsIds));
      seen.add(row.id);
    }
  }
  for (const plugin of ui) {
    // A bundled UI plugin has no card here; one with no engine row and a non-bundled origin is Yours.
    if (!seen.has(plugin.id) && plugin.origin !== "builtin" && !system.some((row) => row.id === plugin.id)) {
      community.push(toCommunity(undefined, plugin, settingsIds));
    }
  }
  return { core: byTitle(core), community: byTitle(community) };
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
/** The order of the core groups, and their names in plain words. */
export const CATEGORY_ORDER: readonly PluginCategory[] = ["computer", "browser", "voice", "models", "data", "review", "integration", "other"];
export const CATEGORY_LABELS: Record<PluginCategory, string> = {
  computer: "Computer",
  browser: "Browser",
  voice: "Voice",
  models: "Models",
  data: "Data",
  review: "Review",
  integration: "Integrations",
  other: "Other",
};

const coreTexts = (plugin: CorePlugin): readonly string[] => [plugin.title, plugin.id, plugin.description, plugin.category, plugin.module];

/** The core plugins cut to what the search matches (every word, any order, any case), grouped by category in the fixed order. Empty groups are left out. */
export function coreCategories(core: readonly CorePlugin[], search: string): { readonly category: PluginCategory; readonly label: string; readonly plugins: CorePlugin[] }[] {
  const found = core.filter((plugin) => matchesSearch(search, ...coreTexts(plugin)));
  return CATEGORY_ORDER.map((category) => ({ category, label: CATEGORY_LABELS[category], plugins: found.filter((plugin) => plugin.category === category) })).filter((group) => group.plugins.length > 0);
}

const communityTexts = (plugin: CommunityPlugin): readonly string[] => [plugin.title, plugin.id, plugin.description, plugin.author ?? "", plugin.trust, ...plugin.entries.map((entry) => entry.id)];

/** The community plugins cut by the search, in two views: Installed (marketplace) and Yours (user, or self-edited). */
export function communityViews(community: readonly CommunityPlugin[], search: string): { readonly installed: CommunityPlugin[]; readonly yours: CommunityPlugin[] } {
  const found = community.filter((plugin) => matchesSearch(search, ...communityTexts(plugin)));
  return { installed: found.filter((plugin) => plugin.trust === "marketplace"), yours: found.filter((plugin) => plugin.trust !== "marketplace") };
}

export type CoreSwitch = "on" | "off" | "locked";

/** The state of a core row's switch: a plugin that cannot be disabled shows a lock, not a switch. */
export const coreSwitch = (plugin: CorePlugin): CoreSwitch => (!plugin.canDisable ? "locked" : plugin.enabled ? "on" : "off");

/** Whether the person changed the plugin from what ships (the row shows a badge and Reset). */
export const isChanged = (plugin: CorePlugin): boolean => plugin.changed;

const CAPABILITY_WORDS: Record<string, string> = {
  contribute_tools: "Add tools the agent can use.",
  contribute_skills: "Add skills.",
  contribute_agents: "Add agents.",
  contribute_commands: "Add commands.",
  contribute_ui: "Add screens and panels to this app.",
  contribute_prompts: "Add prompts.",
  hooks_observe: "Watch what happens in your sessions.",
  hooks_gate: "Allow or stop actions in your sessions.",
  turn_tools: "Add tools to single turns.",
  delegate_options: "Change how work is handed to other agents.",
  data: "Keep its own data.",
  files: "Keep files.",
  vectors: "Keep search indexes.",
  events_publish: "Send its own events.",
  events_subscribe: "Listen to events.",
  native: "Run native code on your computer.",
  network: "Connect to the network.",
  fs: "Use files and folders on your computer.",
  secrets: "Read stored secrets.",
  browser_automation: "Control a web browser.",
  computer_automation: "Control your computer.",
  dictation: "Listen to dictation phrases.",
  mcp_servers: "Start MCP servers.",
  replace_prompt: "Replace the system prompt.",
  replace_seam: "Replace a core part of the host.",
};

const UNKNOWN_CAPABILITY = "Asks for a permission this app does not know.";

/** Plain words for a capability wire string: `contribute_tools`, `data:notes`, `network:api.example.com`, `fs:/work:read`, `events_subscribe:plugin_events`. Unknown ones get a safe fallback. */
export function capabilityWords(capability: string): string {
  const [name = "", ...args] = capability.split(":");
  const base = CAPABILITY_WORDS[name];
  if (base === undefined) {
    return UNKNOWN_CAPABILITY;
  }
  switch (name) {
    case "fs": {
      const mode = args.at(-1);
      const root = args.slice(0, -1).join(":");
      return root === "" || (mode !== "read" && mode !== "write") ? base : `${mode === "read" ? "Read" : "Read and write"} files in ${root}.`;
    }
    case "data":
      return args[0] === undefined ? base : `Keep its own data in "${args[0]}".`;
    case "network":
      return args[0] === undefined ? base : `Connect to ${args[0]}.`;
    case "events_subscribe":
      return args[0] === undefined ? base : `Listen to events: ${args[0]}.`;
    case "native":
      return args[0] === undefined ? base : `Run native code: ${args[0]}.`;
    case "secrets":
      return args[0] === undefined ? base : `Read the secret "${args[0]}".`;
    case "replace_seam":
      return args[0] === undefined ? base : `Replace a core part of the host: ${args[0]}.`;
    default:
      return base;
  }
}

export const CAPABILITY_STATE_WORDS: Record<CapabilityState, string> = {
  requested: "Waiting for your approval",
  granted: "Allowed",
  denied: "You said no",
  revoked: "You took it back",
  expired: "Allowed until it ended",
  refused: "Not allowed for this kind of plugin",
};

export const capabilityStateWords = (state: CapabilityState): string => CAPABILITY_STATE_WORDS[state];
