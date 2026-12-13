/** `MikroSessionAgentRepository`: `ISessionAgentRepository` over MikroORM. */

import type { AgentRole } from "@agent-harness/core";
import type { ISessionAgentRepository, SessionAgent } from "@agent-harness/sessions";
import { SessionAgentEntity } from "../Entities";
import type { MikroUnit } from "../Unit";

export class MikroSessionAgentRepository implements ISessionAgentRepository {
  constructor(private readonly unit: MikroUnit) {}

  async active(sessionId: string, role: AgentRole): Promise<SessionAgent | null> {
    return await this.unit.one<SessionAgent>(SessionAgentEntity, { sessionId, role, endedAt: null });
  }

  async history(sessionId: string): Promise<readonly SessionAgent[]> {
    const rows = await this.unit.rows<SessionAgent>(SessionAgentEntity, { sessionId });
    // newest binding first; a tie in the clock puts the active one first
    return rows.sort((a, b) => (b.boundAt?.getTime() ?? 0) - (a.boundAt?.getTime() ?? 0) || Number(a.endedAt !== null) - Number(b.endedAt !== null));
  }

  async add(binding: SessionAgent): Promise<void> {
    binding.boundAt ??= this.unit.now();
    await this.unit.insert(SessionAgentEntity, binding);
  }

  async end(id: string, at: Date): Promise<void> {
    await this.unit.update(SessionAgentEntity, { id }, { endedAt: at });
  }
}
