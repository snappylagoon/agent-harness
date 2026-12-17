import type { IAiToolRuntime } from "./Contract";

/** The verdicts of the script tools trust lookup (the same strings `ToolTrust` of `plugin-script-tools` answers); `unknown` is "no such tool": the gate lets the call through. */
export const SCRIPT_TOOL_TRUST = { trusted: "trusted", needsApproval: "needs_approval", unknown: "unknown" } as const;
export type ScriptToolTrust = (typeof SCRIPT_TOOL_TRUST)[keyof typeof SCRIPT_TOOL_TRUST];

/** One script tool as the lists of the app show it: the tool that wins by name (a project tool shadows a user tool of the same name). */
export interface ScriptToolListing {
  readonly name: string;
  readonly description: string;
  readonly access: "read" | "write";
  readonly scope: "user" | "project";
  /** The skill the tool is linked to (`skill` in its manifest); null when it has none. */
  readonly skill: string | null;
  /** The lifecycle state (`active`, `disabled`); `active` is the one the model is offered. */
  readonly state: string;
}

/**
 * The service the script tools plugin mounts under the name `script-tools` (docs/SCRIPT_TOOLS.md). The host reads it, so the host does not import the plugin.
 * Missing service: no script tools, no gate on them.
 */
export interface IScriptToolsService {
  /** The native `script___<name>` tools for the turn that starts now (built again at each turn start); undefined when there are none. */
  turnTools(session: { readonly id: string }, ctx?: unknown): IAiToolRuntime | undefined | Promise<IAiToolRuntime | undefined>;
  /** Whether a script tool may run without a new approval (a project tool on its first run, or after its hash changed, needs one). */
  trustOf(name: string, projectRoot: string | null): ScriptToolTrust;
  /** The script tools that load, in both scopes (a project tool shadows a user tool of the same name), sorted by name. Optional: no list means none. */
  list?(projectRoot: string | null): Promise<readonly ScriptToolListing[]>;
  /** The project root of a session, or null when it has none (a user scope tool needs no root). */
  projectRootOf?(sessionId: string): string | null | Promise<string | null>;
  /**
   * Create tools together (all or nothing: when one fails the ones made before are removed); sets the manifest field `skill` when given. Returns the tool names.
   * Optional: the skill plugin calls it only when it is there.
   */
  createTools?(
    scope: "user" | "project",
    projectRoot: string | null,
    tools: readonly { readonly manifest: Record<string, unknown>; readonly source: string }[],
    author: string | null,
    skill: string | null,
  ): Promise<string[]>;
  /** Delete tools by name (rolls back `createTools`). */
  deleteTools?(scope: "user" | "project", projectRoot: string | null, names: readonly string[]): Promise<void>;
  /** Clear the `skill` link on every tool of a skill; returns the names of those tools. */
  unlinkSkill?(skill: string, scope: "user" | "project", projectRoot: string | null): Promise<string[]>;
}
