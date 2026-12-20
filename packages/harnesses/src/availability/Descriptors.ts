import { HarnessId } from "@agent-harness/core";

export const NewerVersionPolicy = {
  Allowed: "allowed",
  Unsupported: "unsupported",
} as const;
export type NewerVersionPolicy = (typeof NewerVersionPolicy)[keyof typeof NewerVersionPolicy];

export const HarnessModelSource = {
  Descriptor: "descriptor",
  Acp: "acp",
  AppServer: "app_server",
} as const;
export type HarnessModelSource = (typeof HarnessModelSource)[keyof typeof HarnessModelSource];

export interface HarnessModelRow {
  readonly id: string;
  readonly name: string;
  readonly default?: boolean;
  readonly reasoning?: { readonly supportedEfforts: readonly string[]; readonly defaultEffort?: string };
}

export type HarnessModelDiscovery = { readonly source: HarnessModelSource };

export interface HarnessDescriptor {
  readonly id: HarnessId;
  readonly displayName: string;
  readonly executable: string;
  readonly windowsNames: readonly string[];
  readonly versionArgv: readonly string[];
  readonly minimumVersion: string;
  readonly recordedVersion: string;
  readonly newerVersion: NewerVersionPolicy;
  readonly loginArgv: readonly string[];
  readonly installArgv: readonly string[];
  readonly installHint: string;
  readonly authStatusArgv: readonly string[] | null;
  readonly docsUrl: string;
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
    installArgv: ["npm", "install", "-g", "@anthropic-ai/claude-code"],
    installHint: "npm install -g @anthropic-ai/claude-code",
    authStatusArgv: ["auth", "status"],
    docsUrl: "https://code.claude.com/docs",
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
    minimumVersion: "0.177.4",
    recordedVersion: "0.178.0",
    newerVersion: NewerVersionPolicy.Allowed,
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
    newerVersion: NewerVersionPolicy.Allowed,
    loginArgv: ["login"],
    installArgv: [],
    installHint: "Install the Grok CLI from docs.grok.com/build/cli",
    authStatusArgv: null,
    docsUrl: "https://docs.grok.com/build/cli",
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
    newerVersion: NewerVersionPolicy.Allowed,
    loginArgv: ["acp", "--login"],
    installArgv: [],
    installHint: "Install the Antigravity CLI from antigravity.google/docs/cli",
    authStatusArgv: null,
    docsUrl: "https://antigravity.google/docs/cli",
    models: [],
    modelDiscovery: { source: HarnessModelSource.Acp },
  },
];

export function descriptorOf(id: HarnessId): HarnessDescriptor {
  const row = HARNESS_DESCRIPTORS.find((d) => d.id === id);
  if (row === undefined) {
    throw new Error(`unknown harness id: ${id}`);
  }
  return row;
}
