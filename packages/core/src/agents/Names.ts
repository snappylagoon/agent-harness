export const AgentScope = {
  Shipped: "shipped",
  User: "user",
  Project: "project",
  Bundle: "bundle",
} as const;
export type AgentScope = (typeof AgentScope)[keyof typeof AgentScope];

const leadRole = "primary";
export const AgentRole = {
  Lead: leadRole,
  /** @deprecated Use AgentRole.Lead. */
  Primary: leadRole,
  Subagent: "subagent",
  /** @deprecated Legacy stored role; read it through agentRoleOf. */
  Delegate: "delegate",
} as const;
export type AgentRole = (typeof AgentRole)[keyof typeof AgentRole];
export type CanonicalAgentRole = Exclude<AgentRole, typeof AgentRole.Delegate>;

/** Read both stored role spellings without changing persisted history. */
export function agentRoleOf(role: unknown): CanonicalAgentRole | null {
  switch (role) {
    case AgentRole.Lead:
      return AgentRole.Lead;
    case AgentRole.Subagent:
    case AgentRole.Delegate:
      return AgentRole.Subagent;
    default:
      return null;
  }
}

export const AgentShellProfile = { Default: "default", ReadOnly: "read_only" } as const;
export type AgentShellProfile = (typeof AgentShellProfile)[keyof typeof AgentShellProfile];

export const AGENT_FORMAT_VERSION = 1;

export const AGENT_SKILL_FILE_LIMITS = { files: 200, fileBytes: 256 * 1024, totalBytes: 2 * 1024 * 1024 } as const;

export const AgentErrorCode = {
  Invalid: "agent_invalid",
  Exists: "agent_exists",
  ReadOnly: "agent_read_only",
  NotConfigured: "agents_not_configured",
} as const;
export type AgentErrorCode = (typeof AgentErrorCode)[keyof typeof AgentErrorCode];
