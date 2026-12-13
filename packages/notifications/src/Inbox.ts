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

  async list(options: { includeSeen?: boolean; limit?: number } = {}): Promise<NotificationRecord[]> {
    return await this.repository.list({ includeSeen: options.includeSeen ?? false, limit: Math.min(options.limit ?? INBOX_PAGE_LIMIT, INBOX_PAGE_LIMIT) });
  }

  async unseenCount(): Promise<number> {
    return await this.repository.unseenCount();
  }

  /** The rows it marked (`ids` null: every unseen one). */
  async markSeen(ids: readonly string[] | null): Promise<NotificationRecord[]> {
    return await this.repository.markSeen(ids, this.now());
  }

  async dismiss(id: string): Promise<NotificationRecord | null> {
    return await this.repository.dismiss(id, this.now());
  }
}
