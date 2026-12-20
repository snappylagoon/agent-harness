export const SCRIPT_TOOL_TRUST = { trusted: "trusted", needsApproval: "needs_approval", unknown: "unknown" } as const;
export type ScriptToolTrust = (typeof SCRIPT_TOOL_TRUST)[keyof typeof SCRIPT_TOOL_TRUST];

export interface ScriptToolListing {
  readonly name: string;
  readonly description: string;
  readonly access: "read" | "write";
  readonly scope: "user" | "project";
  readonly skill: string | null;
  readonly state: string;
}

export interface IScriptToolsService {
  createTools?(
    scope: "user" | "project",
    projectRoot: string | null,
    tools: readonly { readonly manifest: Record<string, unknown>; readonly source: string }[],
    author: string | null,
    skill: string | null,
  ): Promise<string[]>;
  deleteTools?(scope: "user" | "project", projectRoot: string | null, names: readonly string[]): Promise<void>;
  unlinkSkill?(skill: string, scope: "user" | "project", projectRoot: string | null): Promise<string[]>;
}
