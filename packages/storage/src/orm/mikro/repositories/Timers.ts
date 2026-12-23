import { type Timer, TimerState } from "@agent-harness/core";
import type { ITimerRepository } from "@agent-harness/sessions";
import { AgentTimerEntity } from "../Entities";
import type { MikroUnit } from "../Unit";
import { without } from "./Support";

export class MikroTimerRepository implements ITimerRepository {
  constructor(private readonly unit: MikroUnit) {}

  async add(timer: Timer): Promise<void> {
    await this.unit.insert(AgentTimerEntity, timer);
  }

  async get(tenant: string, id: string): Promise<Timer | null> {
    return await this.unit.one<Timer>(AgentTimerEntity, { tenant, id });
  }

  async list(tenant: string, filter: { readonly sessionId?: string; readonly state?: TimerState } = {}): Promise<readonly Timer[]> {
    return await this.unit.rows<Timer>(
      AgentTimerEntity,
      { tenant, ...(filter.sessionId === undefined ? {} : { sessionId: filter.sessionId }), ...(filter.state === undefined ? {} : { state: filter.state }) },
      { orderBy: { createdAt: "asc", id: "asc" } },
    );
  }

  async countOpen(tenant: string, sessionId: string): Promise<number> {
    return await this.unit.count(AgentTimerEntity, { tenant, sessionId, state: { $in: [TimerState.Active, TimerState.Paused] } });
  }

  async due(now: Date, limit: number): Promise<readonly Timer[]> {
    return await this.unit.rows<Timer>(AgentTimerEntity, { state: TimerState.Active, nextDueAt: { $lte: now } }, { orderBy: { nextDueAt: "asc", id: "asc" }, limit });
  }

  async move(next: Timer, expected: { readonly state: TimerState; readonly nextDueAt: Date | null }): Promise<boolean> {
    const changed = await this.unit.update(AgentTimerEntity, { tenant: next.tenant, id: next.id, state: expected.state, nextDueAt: expected.nextDueAt }, without(next, "tenant", "id"));
    return changed > 0;
  }
}
