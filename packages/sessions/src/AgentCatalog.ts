import type { AgentDefinition } from "@agent-harness/core";

/** What an agent names that this host does not have: the skills, MCP servers and tools it needs and cannot find. */
export type AgentMissing = {
  readonly skills: readonly string[];
  readonly mcp: readonly string[];
  readonly tools: readonly string[];
};

/** One agent of the catalog, as bind reads it. */
export type AgentCatalogEntry = {
  /** The definition; a catalog that read an `instructionsFile` puts its text in `instructions`. */
  readonly definition: AgentDefinition;
  /** The text of the `instructionsFile` the definition names, when the catalog read it: bind snapshots it as the instructions. */
  readonly instructionsText?: string;
  /** The content hash (`agentRevision`). */
  readonly revision: string;
  /** What the definition names that is not here now (empty lists: it resolves). */
  missing(): AgentMissing | Promise<AgentMissing>;
};

/**
 * `IAgentCatalog`: where bind finds an agent by id (`code-reviewer`, `bundle:agent`). The sessions package does not know where
 * agents live: the host supplies one over its `agents` registry, a test supplies a map. Null from `get`: no such agent.
 */
export interface IAgentCatalog {
  get(id: string): AgentCatalogEntry | null | Promise<AgentCatalogEntry | null>;
}

/** Whether `missing` names anything. */
export const agentIsMissing = (missing: AgentMissing): boolean => missing.skills.length + missing.mcp.length + missing.tools.length > 0;
