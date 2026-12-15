import type { BusEvent } from "@agent-harness/event-bus";
import { EventType, MemoryBus } from "@agent-harness/event-bus";
import { type Channel, type Notification, NotificationService, type NotificationServiceOptions } from "@agent-harness/notifications";
import type { INotificationRepository, NotificationListOptions, NotificationPreferenceRecord, NotificationRecord } from "@agent-harness/storage/Notifications";

/** The port over a Map: what the storage test proves on the real tables. */
export class MemoryNotifications implements INotificationRepository {
  readonly rows = new Map<string, NotificationRecord>();
  /** notification id -> person -> that person's state. A row with no entry is a legacy row visible to everyone with its own state. */
  readonly recipients = new Map<string, Map<string, { seenAt: Date | null; dismissedAt: Date | null }>>();
  readonly preferences = new Map<string, NotificationPreferenceRecord[]>();

  /** The row as one person sees it, or null when they may not. */
  private viewFor(personId: string, row: NotificationRecord): NotificationRecord | null {
    const people = this.recipients.get(row.id);
    if (people === undefined) {
      return { ...row };
    }
    const mine = people.get(personId);
    return mine === undefined ? null : { ...row, seenAt: mine.seenAt, dismissedAt: mine.dismissedAt };
  }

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

  async addRecipients(notificationId: string, personIds: readonly string[]): Promise<void> {
    const people = this.recipients.get(notificationId) ?? new Map();
    for (const personId of personIds) {
      if (!people.has(personId)) {
        people.set(personId, { seenAt: null, dismissedAt: null });
      }
    }
    this.recipients.set(notificationId, people);
  }
  async listForPerson(personId: string, options: NotificationListOptions): Promise<NotificationRecord[]> {
    return [...this.rows.values()]
      .map((row) => this.viewFor(personId, row))
      .filter((row): row is NotificationRecord => row !== null && row.dismissedAt === null && (options.includeSeen === true || row.seenAt === null))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, options.limit);
  }
  async unseenCountFor(personId: string): Promise<number> {
    return (await this.listForPerson(personId, { limit: 1000 })).length;
  }
  async markSeenFor(personId: string, ids: readonly string[] | null, at: Date): Promise<NotificationRecord[]> {
    const changed: NotificationRecord[] = [];
    for (const row of this.rows.values()) {
      const view = this.viewFor(personId, row);
      if (view === null || view.seenAt !== null || (ids !== null && !ids.includes(row.id))) {
        continue;
      }
      const mine = this.recipients.get(row.id)?.get(personId);
      if (mine === undefined) {
        row.seenAt = at;
      } else {
        mine.seenAt = at;
      }
      changed.push({ ...view, seenAt: at });
    }
    return changed;
  }
  async dismissFor(personId: string, id: string, at: Date): Promise<NotificationRecord | null> {
    const row = this.rows.get(id);
    const view = row === undefined ? null : this.viewFor(personId, row);
    if (row === undefined || view === null || view.dismissedAt !== null) {
      return null;
    }
    const mine = this.recipients.get(id)?.get(personId) ?? row;
    mine.dismissedAt = at;
    mine.seenAt ??= at;
    return { ...view, dismissedAt: at, seenAt: mine.seenAt };
  }
  async findUnseenFor(personId: string, kind: string, subject: string): Promise<NotificationRecord | null> {
    return (
      (await this.listForPerson(personId, { limit: 1000 })).find((row) => row.kind === kind && row.subject === subject) ?? null
    );
  }
  async getPreferences(personId: string): Promise<NotificationPreferenceRecord[]> {
    return [...(this.preferences.get(personId) ?? [])];
  }
  async setPreferences(personId: string, rows: readonly Omit<NotificationPreferenceRecord, "personId">[]): Promise<void> {
    const kept = (this.preferences.get(personId) ?? []).filter((old) => !rows.some((row) => row.kind === old.kind && row.channel === old.channel));
    this.preferences.set(personId, [...kept, ...rows.map((row) => ({ personId, ...row }))]);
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

export const issueEvent = (type: string, data: Record<string, unknown>, id?: string): BusEvent => ({ ...busEvent(type, data, id), subject: (data["issue_id"] as string | undefined) ?? null });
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
