import { HarnessId } from "@agent-harness/core";

/** What a version newer than `recordedVersion` means: the harness still runs, or it is held back as `unsupported_version`. */
export const NewerVersionPolicy = {
  Allowed: "allowed",
  Unsupported: "unsupported",
} as const;
export type NewerVersionPolicy = (typeof NewerVersionPolicy)[keyof typeof NewerVersionPolicy];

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
  },
  {
    id: HarnessId.Codex,
    displayName: "Codex",
    executable: "codex",
    windowsNames: ["codex.cmd", "codex.exe"],
    versionArgv: ["--version"],
    minimumVersion: "0.161.0",
    recordedVersion: "0.161.0",
    newerVersion: NewerVersionPolicy.Allowed,
    loginArgv: ["login"],
    installHint: "npm install -g @openai/codex",
    authStatusArgv: ["login", "status"],
    docsUrl: "https://developers.openai.com/codex",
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
