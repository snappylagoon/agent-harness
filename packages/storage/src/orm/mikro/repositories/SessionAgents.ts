
import { AgentRole } from "@agent-harness/core";
import type { ISessionAgentRepository, SessionAgent } from "@agent-harness/sessions";
import { SessionAgentEntity } from "../Entities";
import type { MikroUnit } from "../Unit";

// Old rows are kept intact; all repository results and new bindings use the current role.
const LEGACY_SUBAGENT_ROLE = "delegate";

function roleOf(role: string): AgentRole {
  return (role === LEGACY_SUBAGENT_ROLE ? AgentRole.Subagent : role) as AgentRole;
}

function bindingOf(binding: SessionAgent): SessionAgent {
  return { ...binding, role: roleOf(binding.role) };
}

export class MikroSessionAgentRepository implements ISessionAgentRepository {
  constructor(private readonly unit: MikroUnit) {}

  async active(sessionId: string, role: AgentRole): Promise<SessionAgent | null> {
    const currentRole = roleOf(role);
    const storedRole = currentRole === AgentRole.Subagent ? { $in: [AgentRole.Subagent, LEGACY_SUBAGENT_ROLE] } : currentRole;
    const found = await this.unit.one<SessionAgent>(SessionAgentEntity, { sessionId, role: storedRole, endedAt: null });
    return found === null ? null : bindingOf(found);
  }

  async history(sessionId: string): Promise<readonly SessionAgent[]> {
    const rows = await this.unit.rows<SessionAgent>(SessionAgentEntity, { sessionId });
    return rows.map(bindingOf).sort((a, b) => (b.boundAt?.getTime() ?? 0) - (a.boundAt?.getTime() ?? 0) || Number(a.endedAt !== null) - Number(b.endedAt !== null));
  }

  async add(binding: SessionAgent): Promise<void> {
    binding.boundAt ??= this.unit.now();
    await this.unit.insert(SessionAgentEntity, bindingOf(binding));
  }

  async end(id: string, at: Date): Promise<void> {
    await this.unit.update(SessionAgentEntity, { id }, { endedAt: at });
  }
}
