import { AgentRole, agentRoleOf, canonicalAgentId } from "@agent-harness/core";
import type { SessionAgent } from "./records";
import type { ISessionUnitOfWork } from "./repositories";

export async function activeBindingOf(uow: ISessionUnitOfWork, sessionId: string): Promise<SessionAgent | null> {
  const binding = (await uow.sessionAgents.active(sessionId, AgentRole.Primary))
    ?? (await uow.sessionAgents.active(sessionId, AgentRole.Subagent))
    ?? (await uow.sessionAgents.active(sessionId, AgentRole.Delegate));
  if (binding === null) return null;
  const agentId = canonicalAgentId(binding.agentId);
  const role = agentRoleOf(binding.role) ?? binding.role;
  return agentId === binding.agentId && role === binding.role ? binding : { ...binding, agentId, role };
}

export async function effectiveAgentRef(uow: ISessionUnitOfWork, sessionId: string, agentRef: string): Promise<string> {
  const binding = await uow.sessionAgents.active(sessionId, AgentRole.Primary);
  return binding === null ? agentRef : binding.agentId;
}
