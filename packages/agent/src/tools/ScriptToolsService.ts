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
 * The service the script tools plugin mounts under the name `script-tools` (docs/SCRIPT_TOOLS.md). It only carries the writer operations the skills plugin uses for a skill and tool pair
 * (the turn tools, the lists and the gate go through the plugin's own seams). Missing service: the skills plugin writes no tool pair.
 */
export interface IScriptToolsService {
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
