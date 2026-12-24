import { type Timer, TimerState } from "@agent-harness/core";
import type { ITimerRepository } from "@agent-harness/sessions";
import { EventType, type EventTypeName } from "@agent-harness/event-bus";
import { AgentTimerEntity } from "../Entities";
import type { MikroUnit } from "../Unit";
import { emitEvent } from "./Emit";
import { without } from "./Support";

async function emitTimer(unit: MikroUnit, type: EventTypeName, timer: Timer): Promise<void> {
  await emitEvent(unit, type, timer.id, { timer_id: timer.id, session_id: timer.sessionId, status: timer.state, fire_count: timer.fireCount });
}

export class MikroTimerRepository implements ITimerRepository {
  constructor(private readonly unit: MikroUnit) {}

  async add(timer: Timer): Promise<void> {
    await this.unit.insert(AgentTimerEntity, timer);
    await emitTimer(this.unit, EventType.TimerCreated, timer);
  }

  async get(id: string): Promise<Timer | null> {
    return await this.unit.one<Timer>(AgentTimerEntity, { id });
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
    if (changed > 0) {
      await emitTimer(this.unit, EventType.TimerUpdated, next);
    }
    return changed > 0;
  }
}
