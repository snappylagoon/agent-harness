/** The in-app inbox: the channel that writes `notifications` rows, and the list, mark-seen and dismiss functions the methods call. */

import type { INotificationRepository, NotificationRecord } from "@agent-harness/storage";
import { type Channel, ChannelId, type Notification } from "./Channel";

export const INBOX_PAGE_LIMIT = 100;

export class Inbox implements Channel {
  readonly id = ChannelId.Inbox;

  constructor(
    private readonly repository: INotificationRepository,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async deliver(notification: Notification): Promise<void> {
    await this.repository.add({
      id: notification.id,
      kind: notification.kind,
      sessionId: notification.sessionId,
      subject: notification.subject,
      createdAt: notification.createdAt,
      seenAt: null,
      dismissedAt: null,
    });
  }

  /** The recipient rows of a delivered notification, idempotent: a replay adds none. */
  async addRecipients(notificationId: string, personIds: readonly string[]): Promise<void> {
    await this.repository.addRecipients(notificationId, personIds);
  }

  /** The inbox of one person: their own seen and dismissed state on each row. */
  async list(personId: string, options: { includeSeen?: boolean; limit?: number } = {}): Promise<NotificationRecord[]> {
    return await this.repository.listForPerson(personId, { includeSeen: options.includeSeen ?? false, limit: Math.min(options.limit ?? INBOX_PAGE_LIMIT, INBOX_PAGE_LIMIT) });
  }

  async unseenCount(personId: string): Promise<number> {
    return await this.repository.unseenCountFor(personId);
  }

  /** The rows it marked for that person only (`ids` null: every unseen one of theirs). */
  async markSeen(personId: string, ids: readonly string[] | null): Promise<NotificationRecord[]> {
    return await this.repository.markSeenFor(personId, ids, this.now());
  }

  async dismiss(personId: string, id: string): Promise<NotificationRecord | null> {
    return await this.repository.dismissFor(personId, id, this.now());
  }
}
