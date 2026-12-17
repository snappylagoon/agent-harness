import { HarnessId } from "@agent-harness/core";

/** What a version newer than `recordedVersion` means: the harness still runs, or it is held back as `unsupported_version`. */
export const NewerVersionPolicy = {
  Allowed: "allowed",
  Unsupported: "unsupported",
} as const;
export type NewerVersionPolicy = (typeof NewerVersionPolicy)[keyof typeof NewerVersionPolicy];

/** Where the model list of a harness comes from. `Acp` lists come from the agent's own `session/new` answer (steps h4 and h5); until then the descriptor rows are the answer. */
export const HarnessModelSource = {
  Descriptor: "descriptor",
  Acp: "acp",
} as const;
export type HarnessModelSource = (typeof HarnessModelSource)[keyof typeof HarnessModelSource];

/** A model name the CLI itself takes (for example `--model sonnet`). */
export interface HarnessModelRow {
  readonly id: string;
  readonly name: string;
  readonly default?: boolean;
}

/** Where a harness's models come from: a fixed list in the descriptor, or discovery over ACP with the descriptor list as the fallback. */
export type HarnessModelDiscovery = { readonly source: typeof HarnessModelSource.Descriptor } | { readonly source: typeof HarnessModelSource.Acp };

/** One row per harness: everything the probe and the Settings page know about a vendor CLI. No literal of it lives elsewhere. */
export interface HarnessDescriptor {
  readonly id: HarnessId;
  readonly displayName: string;
  /** The executable name without an extension. */
  readonly executable: string;
  /** Shim names tried on Windows, in order (the npm and installer wrappers are `.cmd`). */
  readonly windowsNames: readonly string[];
  readonly versionArgv: readonly string[];
  /** The oldest version the binding works with. */
  readonly minimumVersion: string;
  /** The newest version known to work. Grok and Antigravity: a PLACEHOLDER, never run here (no vendor login); a live check settles it. */
  readonly recordedVersion: string;
  readonly newerVersion: NewerVersionPolicy;
  /** Run in a terminal by the Sign in button. */
  readonly loginArgv: readonly string[];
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
    id: HarnessId.ClaudeCode,
    displayName: "Claude Code",
    executable: "claude",
    windowsNames: ["claude.cmd", "claude.exe"],
    versionArgv: ["--version"],
    minimumVersion: "2.1.0",
    recordedVersion: "2.1.263",
    newerVersion: NewerVersionPolicy.Allowed,
    loginArgv: ["auth", "login"],
    installHint: "npm install -g @anthropic-ai/claude-code",
    authStatusArgv: ["auth", "status"],
    docsUrl: "https://code.claude.com/docs",
    // The aliases `claude --model` accepts. The two full ids are recorded in this repo; a live check settles any newer one.
    models: [
      { id: "sonnet", name: "Sonnet (latest)", default: true },
      { id: "opus", name: "Opus (latest)" },
      { id: "haiku", name: "Haiku (latest)" },
      { id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" },
      { id: "claude-haiku-4-5", name: "Claude Haiku 4.5" },
    ],
    modelDiscovery: { source: HarnessModelSource.Descriptor },
  },
  {
    id: HarnessId.Codex,
    displayName: "Codex",
    executable: "codex",
    windowsNames: ["codex.cmd", "codex.exe"],
    versionArgv: ["--version"],
    minimumVersion: "0.178.0",
    recordedVersion: "0.178.0",
    newerVersion: NewerVersionPolicy.Allowed,
    loginArgv: ["login"],
    installHint: "npm install -g @openai/codex",
    authStatusArgv: ["login", "status"],
    docsUrl: "https://developers.openai.com/codex",
    // PLACEHOLDER: `gpt-5` is the only Codex model id this repo records; the exact list `codex app-server` offers is settled by a live check.
    models: [{ id: "gpt-5", name: "GPT-5", default: true }],
    modelDiscovery: { source: HarnessModelSource.Descriptor },
  },
  {
    id: HarnessId.Grok,
    displayName: "Grok",
    executable: "grok",
    windowsNames: ["grok.cmd", "grok.exe"],
    versionArgv: ["--version"],
    minimumVersion: "0.1.0",
    recordedVersion: "0.1.0",
    newerVersion: NewerVersionPolicy.Allowed,
    loginArgv: ["login"],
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
    windowsNames: ["agy.cmd", "agy.exe"],
    versionArgv: ["--version"],
    minimumVersion: "0.1.0",
    recordedVersion: "0.1.0",
    newerVersion: NewerVersionPolicy.Allowed,
    // `agy` signs in interactively on first run; there is no separate login command.
    loginArgv: [],
    installHint: "Install the Antigravity CLI from antigravity.google/docs/cli",
    authStatusArgv: null,
    docsUrl: "https://antigravity.google/docs/cli",
    // The models come from ACP discovery (`session/new`, steps h4 and h5); no list is known without a login.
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
