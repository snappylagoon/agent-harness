import type { AgentRole } from "@agent-harness/core";
import type { SessionAgent } from "../records";

export interface ISessionAgentRepository {
  active(sessionId: string, role: AgentRole): Promise<SessionAgent | null>;

  history(sessionId: string): Promise<readonly SessionAgent[]>;

  add(binding: SessionAgent): Promise<void>;

  end(id: string, at: Date): Promise<void>;
}
