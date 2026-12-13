/** Where an agent definition lives: the scopes of docs/AGENTS.md. Wire strings, spelled once. */
export const AgentScope = {
  Shipped: "shipped",
  User: "user",
  Project: "project",
  Bundle: "bundle",
} as const;
export type AgentScope = (typeof AgentScope)[keyof typeof AgentScope];

/** What a session bound to an agent is: the one the person talks to, or a child it started. */
export const AgentRole = {
  Primary: "primary",
  Delegate: "delegate",
} as const;
export type AgentRole = (typeof AgentRole)[keyof typeof AgentRole];

/** What a shell call of an agent may do (`shell_profile`): `read_only` runs a command only when it only reads. Mirrors `AiShellProfile` of the agent package. */
export const AgentShellProfile = { Default: "default", ReadOnly: "read_only" } as const;
export type AgentShellProfile = (typeof AgentShellProfile)[keyof typeof AgentShellProfile];

/** The file format's version. A later format can still read this one. */
export const AGENT_FORMAT_VERSION = 1;

/** The inline skill caps (the same numbers as `SKILL_FILE_LIMITS` of the skills plugin, which `core` cannot import). */
export const AGENT_SKILL_FILE_LIMITS = { files: 200, fileBytes: 256 * 1024, totalBytes: 2 * 1024 * 1024 } as const;

/** What the writing methods of the catalogue refuse with (`agents.save`, `agents.delete`, `agents.import`). Each is a row of the protocol's error table. */
export const AgentErrorCode = {
  /** The definition does not read: `detail.errors` lists each key that is wrong. */
  Invalid: "agent_invalid",
  /** An agent of that name is already in the folder (a create never replaces). */
  Exists: "agent_exists",
  /** The agent is shipped or a bundle's: duplicate it to edit it. */
  ReadOnly: "agent_read_only",
  /** The host keeps no folder for agents (no `agents-directory` plugin, or no user folder). */
  NotConfigured: "agents_not_configured",
} as const;
export type AgentErrorCode = (typeof AgentErrorCode)[keyof typeof AgentErrorCode];
