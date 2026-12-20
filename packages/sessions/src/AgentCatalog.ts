import type { AgentDefinition } from "@agent-harness/core";

export type AgentMissing = {
  readonly skills: readonly string[];
  readonly mcp: readonly string[];
  readonly tools: readonly string[];
};

export type AgentCatalogEntry = {
  readonly definition: AgentDefinition;
  readonly instructionsText?: string;
  readonly revision: string;
  missing(): AgentMissing | Promise<AgentMissing>;
};

export interface IAgentCatalog {
  get(id: string): AgentCatalogEntry | null | Promise<AgentCatalogEntry | null>;
}

export const agentIsMissing = (missing: AgentMissing): boolean => missing.skills.length + missing.mcp.length + missing.tools.length > 0;
