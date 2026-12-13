import { AgentRole } from "@agent-harness/core";
import type { SessionAgent } from "./records";
import type { ISessionUnitOfWork } from "./repositories";

/**
 * The agent a session is known by: the agent id of its active primary binding (`session_agents`), else its `agentRef`, the
 * legacy label (docs/AGENTS.md, "agentRef is legacy"). The list filter, the usage grouping and the memory scope read this; a
 * fact stored earlier keeps the ref it was written with.
 */
/** The binding a session runs as: its active primary row, else its active delegate row (a catalog delegate's child). */
export async function activeBindingOf(uow: ISessionUnitOfWork, sessionId: string): Promise<SessionAgent | null> {
  return (await uow.sessionAgents.active(sessionId, AgentRole.Primary)) ?? (await uow.sessionAgents.active(sessionId, AgentRole.Delegate));
}

export async function effectiveAgentRef(uow: ISessionUnitOfWork, sessionId: string, agentRef: string): Promise<string> {
  const binding = await uow.sessionAgents.active(sessionId, AgentRole.Primary);
  return binding === null ? agentRef : binding.agentId;
}
