/** `MikroNotificationRepository`: `INotificationRepository` over MikroORM, on one `MikroUnit`. */

import type { INotificationRepository, NotificationListOptions, NotificationRecord } from "../../../Notifications";
import { NotificationEntity } from "../Entities";
import type { MikroUnit } from "../Unit";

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
}
