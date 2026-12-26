
import { assignmentEventTypeOf, EventType, type BusEvent } from "@agent-harness/event-bus";
import type { EventAppend, EventConsumerRecord, EventDeadLetterRecord, IEventLog } from "../../../EventLog";
import { eventChannel } from "../../../EventWake";
import { EventConsumerEntity, EventDeadLetterEntity, EventLogEntity } from "../Entities";
import type { MikroUnit } from "../Unit";

// Stored history is untouched: replay retains the original event id, sequence and payload.
const ASSIGNMENT_EVENT_ALIASES = [
  [EventType.DelegateStarted, EventType.AssignmentStarted],
  [EventType.DelegateFinished, EventType.AssignmentFinished],
] as const;

function eventOf<T extends { readonly type: string }>(event: T): T {
  const type = assignmentEventTypeOf(event.type);
  return type === null || type === event.type ? event : { ...event, type };
}

function replayTypes(types: readonly string[]): string[] {
  return [...new Set(types.flatMap((type) => {
    const alias = ASSIGNMENT_EVENT_ALIASES.find(([legacy, current]) => type === legacy || type === current);
    return alias === undefined ? [type] : [...alias];
  }))];
}

export class MikroEventLog implements IEventLog {
  constructor(private readonly unit: MikroUnit) {}
  async get(id: string): Promise<BusEvent | null> {
    const found = await this.unit.one<BusEvent>(EventLogEntity, { id });
    return found === null ? null : eventOf(found);
  }

  async append(input: EventAppend): Promise<BusEvent> {
    const event = eventOf(input);
    const seq = await this.unit.use(async (em) => {
      const inserted = await em.insert(EventLogEntity, { ...event } as never);
      if (this.unit.dialect === "postgres") {
        await em.execute("select pg_notify(?, ?)", [eventChannel(this.unit.schema), String(inserted)]);
      }
      return inserted;
    });
    return { seq: Number(seq), ...event };
  }

  async read(after: number, limit: number, types?: readonly string[]): Promise<BusEvent[]> {
    const where = types === undefined ? { seq: { $gt: after } } : { seq: { $gt: after }, type: { $in: replayTypes(types) } };
    const rows = await this.unit.rows<BusEvent>(EventLogEntity, where, { orderBy: { seq: "asc" }, limit });
    return rows.map(eventOf);
  }

  async head(): Promise<number> {
    if (this.unit.dialect === "sqlite") {
      return await this.unit.use(async (em) => {
        const [row] = await em.execute<{ seq: number }[]>(
          "select coalesce((select max(seq) from events), (select seq from sqlite_sequence where name = 'events'), 0) as seq",
        );
        return Number(row?.seq ?? 0);
      });
    }
    const top = await this.unit.rows<{ seq: number }>(EventLogEntity, {}, { orderBy: { seq: "desc" }, limit: 1 });
    if (top[0] !== undefined) {
      return Number(top[0].seq);
    }
    return await this.unit.use(async (em) => {
      const named = await em.execute<{ name: string | null }[]>("select pg_get_serial_sequence('events', 'seq') as name");
      const name = named[0]?.name;
      if (name === null || name === undefined) return 0;
      const state = await em.execute<{ last_value: string | number; is_called: boolean }[]>(`select last_value, is_called from ${name}`);
      return state[0]?.is_called === true ? Number(state[0].last_value) : 0;
    });
  }

  async floor(): Promise<number> {
    const first = await this.unit.rows<{ seq: number }>(EventLogEntity, {}, { orderBy: { seq: "asc" }, limit: 1 });
    return first[0] === undefined ? (await this.head()) + 1 : Number(first[0].seq);
  }

  async trimBefore(seq: number): Promise<number> {
    return await this.unit.delete(EventLogEntity, { seq: { $lt: seq } });
  }

  async trimByAge(cutoff: Date, batch?: number): Promise<number> {
    const time = cutoff.toISOString();
    if (batch === undefined) return await this.unit.delete(EventLogEntity, { time: { $lt: time } });
    return await this.unit.use(async (em) => {
      const result = await em.execute<{ affectedRows: number }>(
        "delete from events where seq in (select seq from events where time < ? order by time, seq limit ?)",
        [time, Math.max(1, batch)],
        "run",
      );
      return result.affectedRows;
    });
  }

  async trimToCount(max: number, batch?: number): Promise<number> {
    const kept = Math.max(0, max);
    const total = await this.unit.count(EventLogEntity, {});
    if (total <= kept) {
      return 0;
    }
    if (kept === 0) {
      return await this.deleteOldest({}, batch);
    }
    const oldest = await this.unit.use(
      async (em) => await em.find(EventLogEntity, {} as never, { orderBy: { seq: "desc" }, offset: kept - 1, limit: 1, disableIdentityMap: true } as never),
    );
    const from = Number((oldest[0] as { seq: number } | undefined)?.seq ?? 0);
    return await this.deleteOldest({ seq: { $lt: from } }, batch);
  }

  private async deleteOldest(where: Record<string, unknown>, batch?: number): Promise<number> {
    if (batch === undefined) {
      return await this.unit.delete(EventLogEntity, where);
    }
    const last = await this.unit.rows<{ seq: number }>(EventLogEntity, where, { fields: ["seq"], orderBy: { seq: "asc" }, offset: Math.max(1, batch) - 1, limit: 1 });
    if (last[0] === undefined) {
      return await this.unit.delete(EventLogEntity, where);
    }
    return await this.unit.delete(EventLogEntity, { $and: [where, { seq: { $lte: Number(last[0].seq) } }] });
  }

  async loadConsumer(name: string): Promise<EventConsumerRecord | null> {
    return await this.unit.one<EventConsumerRecord>(EventConsumerEntity, { name });
  }

  async createConsumer(name: string, lastSeq: number): Promise<EventConsumerRecord> {
    const existing = await this.loadConsumer(name);
    if (existing !== null) {
      return existing;
    }
    const row: EventConsumerRecord = { name, lastSeq, owner: null, leaseUntil: null, updatedAt: this.unit.now() };
    try {
      await this.unit.insert(EventConsumerEntity, row);
      return row;
    } catch (error) {
      const found = await this.loadConsumer(name);
      if (found === null) {
        throw error;
      }
      return found;
    }
  }

  async tryAcquireLease(name: string, owner: string, leaseMs: number): Promise<boolean> {
    const now = this.unit.now();
    const won = await this.unit.race(
      EventConsumerEntity,
      { name, $or: [{ owner: null }, { owner }, { leaseUntil: null }, { leaseUntil: { $lte: now } }] },
      { owner, leaseUntil: new Date(now.getTime() + leaseMs), updatedAt: now },
    );
    return won > 0;
  }

  async renewLease(name: string, owner: string, leaseMs: number): Promise<boolean> {
    const now = this.unit.now();
    const won = await this.unit.race(EventConsumerEntity, { name, owner }, { leaseUntil: new Date(now.getTime() + leaseMs), updatedAt: now });
    return won > 0;
  }

  async releaseLease(name: string, owner: string): Promise<boolean> {
    const won = await this.unit.race(EventConsumerEntity, { name, owner }, { owner: null, leaseUntil: null, updatedAt: this.unit.now() });
    return won > 0;
  }

  async advanceOffset(name: string, owner: string, seq: number): Promise<boolean> {
    const won = await this.unit.race(EventConsumerEntity, { name, owner }, { lastSeq: seq, updatedAt: this.unit.now() });
    return won > 0;
  }

  async addDeadLetter(letter: EventDeadLetterRecord): Promise<void> {
    await this.unit.insert(EventDeadLetterEntity, letter);
  }

  async listDeadLetters(consumer?: string): Promise<EventDeadLetterRecord[]> {
    return await this.unit.rows<EventDeadLetterRecord>(EventDeadLetterEntity, consumer === undefined ? {} : { consumer }, { orderBy: { seq: "asc" } });
  }
}
