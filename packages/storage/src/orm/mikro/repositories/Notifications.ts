/** `MikroNotificationRepository`: `INotificationRepository` over MikroORM, on one `MikroUnit`. */

import type {
  INotificationRepository,
  NotificationListOptions,
  NotificationPreferenceRecord,
  NotificationRecipientRecord,
  NotificationRecord,
} from "../../../Notifications";
import { NotificationEntity, NotificationPreferenceEntity, NotificationRecipientEntity } from "../Entities";
import type { MikroUnit } from "../Unit";
import { select } from "./Support";

/** The recipient row that keeps an old notification (one with no recipient rows) visible to everyone once someone has acted on it. */
const EVERYONE = "*";

export class MikroNotificationRepository implements INotificationRepository {
  constructor(private readonly unit: MikroUnit) {}

  async add(record: NotificationRecord): Promise<boolean> {
    if ((await this.get(record.id)) !== null) {
      return false;
    }
    try {
      await this.unit.insert(NotificationEntity, record);
      return true;
    } catch (error) {
      // a concurrent insert of the same id
      if ((await this.get(record.id)) !== null) {
        return false;
      }
      throw error;
    }
  }

  async get(id: string): Promise<NotificationRecord | null> {
    return await this.unit.one<NotificationRecord>(NotificationEntity, { id });
  }

  async findUnseen(kind: string, subject: string): Promise<NotificationRecord | null> {
    return await this.unit.one<NotificationRecord>(NotificationEntity, { kind, subject, seenAt: null, dismissedAt: null });
  }

  async list(options: NotificationListOptions): Promise<NotificationRecord[]> {
    const where = options.includeSeen === true ? { dismissedAt: null } : { dismissedAt: null, seenAt: null };
    return await this.unit.rows<NotificationRecord>(NotificationEntity, where, { orderBy: { createdAt: "desc", id: "desc" }, limit: options.limit });
  }

  async unseenCount(): Promise<number> {
    return await this.unit.count(NotificationEntity, { dismissedAt: null, seenAt: null });
  }

  async markSeen(ids: readonly string[] | null, at: Date): Promise<NotificationRecord[]> {
    const where = ids === null ? { seenAt: null } : { id: { $in: [...ids] }, seenAt: null };
    const rows = await this.unit.rows<NotificationRecord>(NotificationEntity, where, {});
    if (rows.length === 0) {
      return [];
    }
    await this.unit.update(NotificationEntity, { id: { $in: rows.map((row) => row.id) }, seenAt: null }, { seenAt: at });
    return rows.map((row) => ({ ...row, seenAt: at }));
  }

  async dismiss(id: string, at: Date): Promise<NotificationRecord | null> {
    const row = await this.get(id);
    if (row === null || row.dismissedAt !== null) {
      return null;
    }
    const seenAt = row.seenAt ?? at;
    await this.unit.update(NotificationEntity, { id }, { dismissedAt: at, seenAt });
    return { ...row, dismissedAt: at, seenAt };
  }

  async addRecipients(notificationId: string, personIds: readonly string[]): Promise<void> {
    for (const personId of new Set(personIds)) {
      const where = { notificationId, personId };
      if ((await this.unit.one<NotificationRecipientRecord>(NotificationRecipientEntity, where)) !== null) {
        continue;
      }
      try {
        await this.unit.insert(NotificationRecipientEntity, { notificationId, personId, seenAt: null, dismissedAt: null });
      } catch (error) {
        // a concurrent insert of the same pair
        if ((await this.unit.one<NotificationRecipientRecord>(NotificationRecipientEntity, where)) === null) {
          throw error;
        }
      }
    }
  }

  async listForPerson(personId: string, options: NotificationListOptions): Promise<NotificationRecord[]> {
    return await this.visible(personId, options.includeSeen === true, options.limit);
  }

  async unseenCountFor(personId: string): Promise<number> {
    const [row] = await select<{ n: number | string }>(this.unit,
      `select count(*) as n from notifications n
        left join notification_recipients own on own.notification_id = n.id and own.person_id = ?
        left join notification_recipients shared on shared.notification_id = n.id and shared.person_id = ?
        where (own.notification_id is not null and own.seen_at is null and own.dismissed_at is null)
           or (own.notification_id is null and shared.notification_id is not null and shared.seen_at is null and shared.dismissed_at is null)
           or (n.seen_at is null and n.dismissed_at is null
               and not exists (select 1 from notification_recipients r where r.notification_id = n.id))`,
      [personId, EVERYONE],
    );
    return Number(row?.n ?? 0);
  }

  async markSeenFor(personId: string, ids: readonly string[] | null, at: Date): Promise<NotificationRecord[]> {
    const wanted = ids === null ? null : new Set(ids);
    const changed: NotificationRecord[] = [];
    for (const row of await this.visible(personId, false, Number.POSITIVE_INFINITY)) {
      if (wanted !== null && !wanted.has(row.id)) {
        continue;
      }
      await this.setState(personId, row, { seenAt: at });
      changed.push({ ...row, seenAt: at });
    }
    return changed;
  }

  async dismissFor(personId: string, id: string, at: Date): Promise<NotificationRecord | null> {
    const row = (await this.visible(personId, true, Number.POSITIVE_INFINITY, [id]))[0];
    if (row === undefined) {
      return null;
    }
    const seenAt = row.seenAt ?? at;
    await this.setState(personId, row, { seenAt, dismissedAt: at });
    return { ...row, seenAt, dismissedAt: at };
  }

  async findUnseenFor(personId: string, kind: string, subject: string): Promise<NotificationRecord | null> {
    const candidates = await this.unit.rows<NotificationRecord>(NotificationEntity, { kind, subject }, { orderBy: { createdAt: "desc", id: "desc" } });
    return (await this.merged(personId, candidates)).find((row) => row.seenAt === null && row.dismissedAt === null) ?? null;
  }

  async getPreferences(personId: string): Promise<NotificationPreferenceRecord[]> {
    return await this.unit.rows<NotificationPreferenceRecord>(NotificationPreferenceEntity, { personId }, { orderBy: { kind: "asc", channel: "asc" } });
  }

  async setPreferences(personId: string, rows: readonly Omit<NotificationPreferenceRecord, "personId">[]): Promise<void> {
    for (const { kind, channel, enabled } of rows) {
      const changed = await this.unit.update(NotificationPreferenceEntity, { personId, kind, channel }, { enabled });
      if (changed === 0) {
        await this.unit.insert(NotificationPreferenceEntity, { personId, kind, channel, enabled });
      }
    }
  }

  /** The person's view of `rows`: a row with recipient rows is kept only for those people, with their state; a row with none is the legacy shared state. */
  private async merged(personId: string, rows: readonly NotificationRecord[]): Promise<NotificationRecord[]> {
    if (rows.length === 0) {
      return [];
    }
    const recipients = await this.unit.rows<NotificationRecipientRecord>(NotificationRecipientEntity, { notificationId: { $in: rows.map((row) => row.id) } });
    const withRecipients = new Set(recipients.map((recipient) => recipient.notificationId));
    const own = new Map(recipients.filter((recipient) => recipient.personId === personId).map((recipient) => [recipient.notificationId, recipient]));
    const shared = new Map(recipients.filter((recipient) => recipient.personId === EVERYONE).map((recipient) => [recipient.notificationId, recipient]));
    const view: NotificationRecord[] = [];
    for (const row of rows) {
      const state = own.get(row.id) ?? shared.get(row.id);
      if (state !== undefined) {
        view.push({ ...row, seenAt: state.seenAt, dismissedAt: state.dismissedAt });
      } else if (!withRecipients.has(row.id)) {
        view.push(row);
      }
    }
    return view;
  }

  /** Newest first, not dismissed (and not seen unless `includeSeen`), read a page at a time until `limit` rows are found. */
  private async visible(personId: string, includeSeen: boolean, limit: number, ids?: readonly string[]): Promise<NotificationRecord[]> {
    const PAGE = 200;
    const found: NotificationRecord[] = [];
    for (let offset = 0; found.length < limit; offset += PAGE) {
      const where = ids === undefined ? {} : { id: { $in: [...ids] } };
      const page = await this.unit.rows<NotificationRecord>(NotificationEntity, where, { orderBy: { createdAt: "desc", id: "desc" }, limit: PAGE, offset });
      for (const row of await this.merged(personId, page)) {
        if (row.dismissedAt === null && (includeSeen || row.seenAt === null)) {
          found.push(row);
        }
      }
      if (page.length < PAGE) {
        break;
      }
    }
    return found.slice(0, limit);
  }

  /**
   * Writes the person's recipient row: updates it, or creates it. The first row of an old notification (no recipient rows) is
   * preceded by an `EVERYONE` row carrying the shared state, so the others still see it; the shared row itself stays.
   */
  private async setState(personId: string, row: NotificationRecord, state: { seenAt: Date; dismissedAt?: Date }): Promise<void> {
    const notificationId = row.id;
    if ((await this.unit.update(NotificationRecipientEntity, { notificationId, personId }, state)) > 0) {
      return;
    }
    if ((await this.unit.count(NotificationRecipientEntity, { notificationId })) === 0) {
      await this.unit.insert(NotificationRecipientEntity, { notificationId, personId: EVERYONE, seenAt: row.seenAt, dismissedAt: row.dismissedAt });
    }
    await this.unit.insert(NotificationRecipientEntity, { notificationId, personId, dismissedAt: null, ...state });
  }
}
