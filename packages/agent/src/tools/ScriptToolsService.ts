import type { IAiToolRuntime } from "./Contract";

/** The verdicts of the script tools trust lookup (the same strings `ToolTrust` of `plugin-script-tools` answers); `unknown` is "no such tool": the gate lets the call through. */
export const SCRIPT_TOOL_TRUST = { trusted: "trusted", needsApproval: "needs_approval", unknown: "unknown" } as const;
export type ScriptToolTrust = (typeof SCRIPT_TOOL_TRUST)[keyof typeof SCRIPT_TOOL_TRUST];

/**
 * The service the script tools plugin mounts under the name `script-tools` (docs/SCRIPT_TOOLS.md). The host reads it, so the host does not import the plugin.
 * Missing service: no script tools, no gate on them.
 */
export interface IScriptToolsService {
  /** The native `script___<name>` tools for the turn that starts now (built again at each turn start); undefined when there are none. */
  turnTools(session: { readonly id: string }, ctx?: unknown): IAiToolRuntime | undefined | Promise<IAiToolRuntime | undefined>;
  /** Whether a script tool may run without a new approval (a project tool on its first run, or after its hash changed, needs one). */
  trustOf(name: string, projectRoot: string | null): ScriptToolTrust;
  /** The project root of a session, or null when it has none (a user scope tool needs no root). */
  projectRootOf?(sessionId: string): string | null | Promise<string | null>;
}
