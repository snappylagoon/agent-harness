import { AgentRole } from "@agent-harness/core";
import type { SessionAgent } from "./records";
import type { ISessionUnitOfWork } from "./repositories";

export async function activeBindingOf(uow: ISessionUnitOfWork, sessionId: string): Promise<SessionAgent | null> {
  return (await uow.sessionAgents.active(sessionId, AgentRole.Primary)) ?? (await uow.sessionAgents.active(sessionId, AgentRole.Delegate));
}

export async function effectiveAgentRef(uow: ISessionUnitOfWork, sessionId: string, agentRef: string): Promise<string> {
  const binding = await uow.sessionAgents.active(sessionId, AgentRole.Primary);
  return binding === null ? agentRef : binding.agentId;
}
