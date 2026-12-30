import { HarnessId } from "@agent-harness/core/Authoring";

import { harnessModelLimits } from "./KnownModelLimits";

/** Where the model list of a harness comes from. `Acp` lists come from the agent's own `session/new` answer (steps h4 and h5); until then the descriptor rows are the answer. */
export const HarnessModelSource = {
  Descriptor: "descriptor",
  Acp: "acp",
  AppServer: "app_server",
  ClaudeCli: "claude_cli",
} as const;
export type HarnessModelSource = (typeof HarnessModelSource)[keyof typeof HarnessModelSource];

/** Limit metadata belongs to the exact model advertised by an installed harness, never a display-name match. */
export type HarnessModelTokenLimit = {
  readonly value: number;
  readonly source: {
    readonly kind: HarnessModelSource;
    readonly field: string;
    readonly modelId: string;
    readonly retrievedAt: string;
    readonly scope: "installed_model";
    readonly harnessVersion?: string;
  };
};

export type HarnessModelLimits = {
  readonly contextTokens?: HarnessModelTokenLimit;
  readonly maxPromptTokens?: HarnessModelTokenLimit;
  readonly maxOutputTokens?: HarnessModelTokenLimit;
};

/** A model name the CLI itself takes (for example `--model sonnet`). */
export interface HarnessModelRow {
  readonly id: string;
  readonly name: string;
  readonly default?: boolean;
  readonly reasoning?: { readonly supportedEfforts: readonly string[]; readonly defaultEffort?: string };
  readonly limits?: HarnessModelLimits;
}

/** Where a harness's models come from: a fixed list in the descriptor, or discovery over ACP with the descriptor list as the fallback. */
export type HarnessModelDiscovery = { readonly source: HarnessModelSource };

/** Attach the documented limits of a descriptor's exact model identities (aliases included). */
function descriptorModels(rows: readonly HarnessModelRow[], harnessVersion: string): readonly HarnessModelRow[] {
  return rows.map((row) => {
    const limits = harnessModelLimits(row.id, HarnessModelSource.Descriptor, harnessVersion);
    return limits === undefined ? row : { ...row, limits };
  });
}

/** Anthropic's own installer: it needs no Node. On Windows it names PowerShell, so the line runs from any shell. */
export function claudeInstallArgv(platform: NodeJS.Platform = process.platform): readonly string[] {
  return platform === "win32"
    ? ["powershell", "-NoProfile", "-Command", '"irm https://claude.ai/install.ps1 | iex"']
    : ["curl", "-fsSL", "https://claude.ai/install.sh", "|", "bash"];
}

/** One row per harness: everything the probe and the Settings page know about a vendor CLI. No literal of it lives elsewhere. */
export interface HarnessDescriptor {
  readonly id: HarnessId;
  readonly displayName: string;
  /** The executable name without an extension. */
  readonly executable: string;
  /** Shim names tried on Windows, in order (the npm and installer wrappers are `.cmd`). */
  readonly windowsNames: readonly string[];
  readonly versionArgv: readonly string[];
  /** The oldest version the binding works with. Every newer one runs: there is no ceiling and no list. */
  readonly minimumVersion: string;
  /** The last version tried here; information only. Grok and Antigravity: a PLACEHOLDER, never run here (no vendor login). */
  readonly recordedVersion: string;
  /** Run in a terminal by the Sign in button. */
  readonly loginArgv: readonly string[];
  /** Run in a terminal by the Install button; empty when installed via a web installer/docs instead of a CLI command. */
  readonly installArgv: readonly string[];
  /** Run instead of `installArgv` when the installed version is too old. */
  readonly updateArgv?: readonly string[];
  readonly installHint: string;
  /** `null` means no status command is known: the probe cannot tell, and treats a working version as `ready`. */
  readonly authStatusArgv: readonly string[] | null;
  readonly docsUrl: string;
  /** The models the CLI takes by name. Empty when the list comes from ACP discovery only (Grok, Antigravity). */
  readonly models: readonly HarnessModelRow[];
  readonly modelDiscovery: HarnessModelDiscovery;
}

export const HARNESS_DESCRIPTORS: readonly HarnessDescriptor[] = [
  {
    id: HarnessId.OpenCode,
    displayName: "OpenCode",
    executable: "opencode",
    windowsNames: ["opencode.exe", "opencode.cmd"],
    versionArgv: ["--version"],
    minimumVersion: "1.19.6",
    // User-supplied baseline; actual ACP options are probed separately by Astra.
    recordedVersion: "1.19.6",
    loginArgv: ["auth", "login"],
    installArgv: [],
    installHint: "Install OpenCode from opencode.ai/docs",
    authStatusArgv: null,
    docsUrl: "https://opencode.ai/docs/",
    models: [],
    modelDiscovery: { source: HarnessModelSource.Acp },
  },
  {
    id: HarnessId.ClaudeCode,
    displayName: "Claude Code",
    executable: "claude",
    windowsNames: ["claude.cmd", "claude.exe"],
    versionArgv: ["--version"],
    minimumVersion: "2.1.0",
    recordedVersion: "2.1.358",
    loginArgv: ["auth", "login"],
    installArgv: claudeInstallArgv(),
    updateArgv: ["claude", "update"],
    installHint: claudeInstallArgv().join(" "),
    authStatusArgv: ["auth", "status"],
    docsUrl: "https://code.claude.com/docs",
    // Limit metadata only. Discovery decides which identities are selectable.
    models: descriptorModels([
      { id: "sonnet", name: "Sonnet (latest)", default: true },
      { id: "opus", name: "Opus (latest)" },
      { id: "haiku", name: "Haiku (latest)" },
      { id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" },
      { id: "claude-haiku-4-5", name: "Claude Haiku 4.5" },
    ], "2.1.263"),
    modelDiscovery: { source: HarnessModelSource.ClaudeCli },
  },
  {
    id: HarnessId.Codex,
    displayName: "Codex",
    executable: "codex",
    windowsNames: ["codex.cmd", "codex.exe"],
    versionArgv: ["--version"],
    minimumVersion: "0.177.4",
    recordedVersion: "0.180.0",
    loginArgv: ["login"],
    installArgv: ["npm", "install", "-g", "@openai/codex"],
    installHint: "npm install -g @openai/codex",
    authStatusArgv: ["login", "status"],
    docsUrl: "https://developers.openai.com/codex",
    models: [],
    modelDiscovery: { source: HarnessModelSource.AppServer },
  },
  {
    id: HarnessId.Grok,
    displayName: "Grok",
    executable: "grok",
    windowsNames: ["grok.cmd", "grok.exe"],
    versionArgv: ["--version"],
    minimumVersion: "0.1.0",
    recordedVersion: "0.1.0",
    loginArgv: ["login"],
    installArgv: [],
    installHint: "Install the Grok CLI from docs.grok.com/build/cli",
    authStatusArgv: null,
    docsUrl: "https://docs.grok.com/build/cli",
    // The models come from ACP discovery (`session/new`, steps h4 and h5); no list is known without a login.
    models: [],
    modelDiscovery: { source: HarnessModelSource.Acp },
  },
  {
    id: HarnessId.Antigravity,
    displayName: "Antigravity",
    executable: "agy",
    windowsNames: ["agy.exe", "agy.cmd"],
    versionArgv: ["--version"],
    minimumVersion: "0.1.0",
    recordedVersion: "1.6.0",
    // `agy acp --login` logs in interactively with Google and exits (ACP terminal auth).
    loginArgv: ["acp", "--login"],
    installArgv: [],
    installHint: "Install the Antigravity CLI from antigravity.google/docs/cli",
    authStatusArgv: null,
    docsUrl: "https://antigravity.google/docs/cli",
    // The models come from ACP discovery (`session/new`); no list is known without a login.
    models: [],
    modelDiscovery: { source: HarnessModelSource.Acp },
  },
];

/** The row of one harness. */
export function descriptorOf(id: HarnessId): HarnessDescriptor {
  const row = HARNESS_DESCRIPTORS.find((d) => d.id === id);
  if (row === undefined) {
    throw new Error(`unknown harness id: ${id}`);
  }
  return row;
}
