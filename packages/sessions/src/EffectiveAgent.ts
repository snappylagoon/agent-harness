import { AgentRole, canonicalAgentId } from "@agent-harness/core";
import type { SessionAgent } from "./records";
import type { ISessionUnitOfWork } from "./repositories";

export async function activeBindingOf(uow: ISessionUnitOfWork, sessionId: string): Promise<SessionAgent | null> {
  const binding = (await uow.sessionAgents.active(sessionId, AgentRole.Primary)) ?? (await uow.sessionAgents.active(sessionId, AgentRole.Delegate));
  if (binding === null) return null;
  const agentId = canonicalAgentId(binding.agentId);
  return agentId === binding.agentId ? binding : { ...binding, agentId };
}

export async function effectiveAgentRef(uow: ISessionUnitOfWork, sessionId: string, agentRef: string): Promise<string> {
  const binding = await uow.sessionAgents.active(sessionId, AgentRole.Primary);
  return binding === null ? agentRef : binding.agentId;
}
