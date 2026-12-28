import { newId } from "@agent-harness/core/Authoring";
import { AgentRole } from "@agent-harness/core";
import type { AgentDefinition } from "@agent-harness/core";
import type { Init } from "./Init";

export type SessionAgentSnapshot = {
  definition: AgentDefinition;
  instructions: string;
  skills: { name: string; hash: string | null }[];
  browserProfile?: { name: string; revision: string | null };
  computerProfile?: { name: string; revision: string | null };
};

export type SessionAgent = {
  id: string;
  tenant: string;
  sessionId: string;
  agentId: string;
  agentRevision: string;
  role: AgentRole;
  definitionSnapshot: SessionAgentSnapshot;
  boundAt: Date | null;
  boundBy: string | null;
  endedAt: Date | null;
};

export function newSessionAgent(init: Init<SessionAgent, "tenant" | "sessionId" | "agentId" | "agentRevision" | "definitionSnapshot">): SessionAgent {
  return { id: newId(), role: AgentRole.Lead, boundAt: null, boundBy: null, endedAt: null, ...init };
}
