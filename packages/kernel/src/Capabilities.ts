// The one home of the plugin capability wire strings (docs/PLUGIN_CAPABILITIES.md). Never grantable, so not in the enum:
// `approve_for_user`, `unmount_others`.

export const PluginCapability = {
  ContributeTools: "contribute_tools",
  ContributeSkills: "contribute_skills",
  ContributeAgents: "contribute_agents",
  ContributeCommands: "contribute_commands",
  ContributeUi: "contribute_ui",
  ContributePrompts: "contribute_prompts",
  HooksObserve: "hooks_observe",
  HooksGate: "hooks_gate",
  TurnTools: "turn_tools",
  DelegateOptions: "delegate_options",
  Data: "data",
  Files: "files",
  Vectors: "vectors",
  EventsPublish: "events_publish",
  EventsSubscribe: "events_subscribe",
  Native: "native",
  Network: "network",
  Fs: "fs",
  Secrets: "secrets",
  BrowserAutomation: "browser_automation",
  ComputerAutomation: "computer_automation",
  Dictation: "dictation",
  InvokeModels: "invoke_models",
  SpawnDelegates: "spawn_delegates",
  McpServers: "mcp_servers",
  ReplacePrompt: "replace_prompt",
  ReplaceSeam: "replace_seam",
} as const;
export type PluginCapabilityName = (typeof PluginCapability)[keyof typeof PluginCapability];

/** How a scoped capability takes its argument: `one` is `name:argument`; `fs` is `fs:<root>:read|write`. */
export const CapabilityScope = { None: "none", One: "one", Fs: "fs" } as const;
export type CapabilityScope = (typeof CapabilityScope)[keyof typeof CapabilityScope];

export const FS_MODES = ["read", "write"] as const;
export type FsMode = (typeof FS_MODES)[number];

/** Which capabilities are scoped. `data:1` etc. take one argument; `events_publish` is unscoped (always `plugin.<id>.**`). */
export const CAPABILITY_SCOPES: Record<PluginCapabilityName, CapabilityScope> = {
  contribute_tools: CapabilityScope.None,
  contribute_skills: CapabilityScope.None,
  contribute_agents: CapabilityScope.None,
  contribute_commands: CapabilityScope.None,
  contribute_ui: CapabilityScope.None,
  contribute_prompts: CapabilityScope.None,
  hooks_observe: CapabilityScope.None,
  hooks_gate: CapabilityScope.None,
  turn_tools: CapabilityScope.None,
  delegate_options: CapabilityScope.None,
  data: CapabilityScope.One,
  files: CapabilityScope.None,
  vectors: CapabilityScope.None,
  events_publish: CapabilityScope.None,
  events_subscribe: CapabilityScope.One,
  native: CapabilityScope.One,
  network: CapabilityScope.One,
  fs: CapabilityScope.Fs,
  secrets: CapabilityScope.One,
  browser_automation: CapabilityScope.None,
  computer_automation: CapabilityScope.None,
  dictation: CapabilityScope.None,
  invoke_models: CapabilityScope.None,
  spawn_delegates: CapabilityScope.None,
  mcp_servers: CapabilityScope.None,
  replace_prompt: CapabilityScope.None,
  replace_seam: CapabilityScope.One,
};

export type ParsedCapability = {
  readonly ok: true;
  readonly name: PluginCapabilityName;
  /** The arguments after the name (`data:notes` gives `["notes"]`; `fs:/work:read` gives `["/work"]`). */
  readonly scope?: readonly string[];
  readonly mode?: FsMode;
};
export type CapabilityParse = ParsedCapability | { readonly ok: false; readonly reason: string };

const NAMES: ReadonlySet<string> = new Set(Object.values(PluginCapability));

const fail = (reason: string): CapabilityParse => ({ ok: false, reason });

/**
 * Parse `name`, `name:argument` or `fs:<root>:read|write`. The rule is simple: split on `:` and require the exact part count
 * the table gives (1 for unscoped, 2 for one argument, 3 for fs), so an argument never contains `:` (a root or host with a
 * port is not expressible here). Names are lower-case; an empty argument, an unknown name or a bad fs mode is refused.
 */
export function parseCapability(wire: string): CapabilityParse {
  const parts = wire.split(":");
  const name = parts[0] ?? "";
  if (!NAMES.has(name)) {
    return fail(`unknown capability "${name}"`);
  }
  const typed = name as PluginCapabilityName;
  const args = parts.slice(1);
  if (args.some((part) => part.length === 0)) {
    return fail("empty argument");
  }
  switch (CAPABILITY_SCOPES[typed]) {
    case CapabilityScope.None:
      return args.length === 0 ? { ok: true, name: typed } : fail(`"${name}" takes no argument`);
    case CapabilityScope.One:
      if (args.length === 0) {
        return fail(`"${name}" needs an argument`);
      }
      return args.length === 1 ? { ok: true, name: typed, scope: args } : fail(`"${name}" takes one argument`);
    case CapabilityScope.Fs: {
      if (args.length !== 2) {
        return fail('"fs" needs a root and a mode: fs:<root>:read or fs:<root>:write');
      }
      const mode = FS_MODES.find((candidate) => candidate === args[1]);
      return mode === undefined ? fail(`bad fs mode "${args[1]}"`) : { ok: true, name: typed, scope: [args[0] as string], mode };
    }
  }
}

/** The inverse of `parseCapability`. */
export function formatCapability(parsed: ParsedCapability): string {
  return [parsed.name, ...(parsed.scope ?? []), ...(parsed.mode === undefined ? [] : [parsed.mode])].join(":");
}
