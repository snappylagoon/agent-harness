import { newId } from "@agent-harness/core/Ids";
import { AgentRole } from "@agent-harness/core";
import type { AgentDefinition } from "@agent-harness/core";
import type { Init } from "./Init";

/**
 * What a binding keeps of the agent it bound, so a turn runs, and is explained, after the file changes or is deleted
 * (docs/AGENTS.md, "Binding"): the normalised definition, its instructions as text (a catalog resolves `instructionsFile`),
 * and the skills by reference with the hash they had when bound (`null` for one with no registry entry).
 */
export type SessionAgentSnapshot = {
  definition: AgentDefinition;
  instructions: string;
  skills: { name: string; hash: string | null }[];
  /** The browser access profile the definition names and its revision when bound (`null`: no such profile then). Absent when the definition names none. */
  browserProfile?: { name: string; revision: string | null };
  /** The computer access profile the definition names and its revision when bound (`null`: no such profile then). Absent when the definition names none. */
  computerProfile?: { name: string; revision: string | null };
};

/**
 * The association of a session and an agent: this session runs as this agent (revision), since when. A session has at most one
 * active `primary` row (`endedAt` null); a rebind ends it and inserts the next, so the rows are the history. No foreign key: the
 * catalog is files, and the snapshot keeps the meaning (`session_agents`).
 */
export type SessionAgent = {
  id: string;
  tenant: string;
  sessionId: string;
  /** The catalog id: `code-reviewer`, `bundle:agent`. */
  agentId: string;
  /** The content hash of the definition that was bound. */
  agentRevision: string;
  role: AgentRole;
  definitionSnapshot: SessionAgentSnapshot;
  boundAt: Date | null;
  boundBy: string | null;
  /** Set when the binding is replaced or removed. */
  endedAt: Date | null;
};

export function newSessionAgent(init: Init<SessionAgent, "tenant" | "sessionId" | "agentId" | "agentRevision" | "definitionSnapshot">): SessionAgent {
  return { id: newId(), role: AgentRole.Primary, boundAt: null, boundBy: null, endedAt: null, ...init };
}
