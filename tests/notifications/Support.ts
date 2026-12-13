import type { BusEvent } from "@agent-harness/event-bus";
import { EventType, MemoryBus } from "@agent-harness/event-bus";
import { type Channel, type Notification, NotificationService, type NotificationServiceOptions } from "@agent-harness/notifications";
import type { INotificationRepository, NotificationRecord } from "@agent-harness/storage/Notifications";

/** The port over a Map: what the storage test proves on the real tables. */
export class MemoryNotifications implements INotificationRepository {
  readonly rows = new Map<string, NotificationRecord>();

  async add(record: NotificationRecord): Promise<boolean> {
    if (this.rows.has(record.id)) {
      return false;
    }
    this.rows.set(record.id, { ...record });
    return true;
  }
  async get(id: string): Promise<NotificationRecord | null> {
    return this.rows.get(id) ?? null;
  }
  async findUnseen(kind: string, subject: string): Promise<NotificationRecord | null> {
    return [...this.rows.values()].find((row) => row.kind === kind && row.subject === subject && row.seenAt === null && row.dismissedAt === null) ?? null;
  }
  async list(options: { includeSeen?: boolean; limit: number }): Promise<NotificationRecord[]> {
    return [...this.rows.values()]
      .filter((row) => row.dismissedAt === null && (options.includeSeen === true || row.seenAt === null))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, options.limit);
  }
  async unseenCount(): Promise<number> {
    return (await this.list({ limit: 1000 })).length;
  }
  async markSeen(ids: readonly string[] | null, at: Date): Promise<NotificationRecord[]> {
    const hit = [...this.rows.values()].filter((row) => row.seenAt === null && (ids === null || ids.includes(row.id)));
    for (const row of hit) {
      row.seenAt = at;
    }
    return hit.map((row) => ({ ...row }));
  }
  async dismiss(id: string, at: Date): Promise<NotificationRecord | null> {
    const row = this.rows.get(id);
    if (row === undefined || row.dismissedAt !== null) {
      return null;
    }
    row.dismissedAt = at;
    row.seenAt ??= at;
    return { ...row };
  }
}

export class RecordingChannel implements Channel {
  readonly delivered: Notification[] = [];
  constructor(readonly id: string = "webhook") {}
  async deliver(notification: Notification): Promise<void> {
    this.delivered.push(notification);
  }
}

let counter = 0;
export function busEvent(type: string, data: Record<string, unknown>, id?: string): BusEvent {
  counter += 1;
  return { seq: counter, id: id ?? `ev${counter}`, type, source: "host", subject: (data["session_id"] as string | undefined) ?? null, time: new Date(0).toISOString(), data };
}

export const waiting = (reason: string, askId: string, sessionId = "s1", id?: string): BusEvent =>
  busEvent(EventType.TurnWaiting, { session_id: sessionId, turn_id: "t1", reason, ask_id: askId }, id);
export const ended = (state: string, sessionId = "s1", id?: string): BusEvent => busEvent(EventType.TurnEnded, { session_id: sessionId, turn_id: "t1", state }, id);

export function setup(options: Partial<NotificationServiceOptions> = {}) {
  const clock = { ms: 1_000_000 };
  const bus = new MemoryBus({ now: () => clock.ms });
  const repository = new MemoryNotifications();
  const service = new NotificationService({ bus, repository, now: () => clock.ms, ...options });
  return { bus, repository, service, clock };
}

/** The `notification.*` events on the bus, in order. */
export async function published(bus: MemoryBus): Promise<BusEvent[]> {
  return (await bus.read(["notification.*"], 0, 1000)).events;
}
