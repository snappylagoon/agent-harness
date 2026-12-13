/**
 * The notification inbox's storage port (types only): the `notifications` table (docs/specs/EVENT_BUS_PLAN.md, section 3.6).
 * The `notifications` package writes and reads it; a row carries ids and a fixed kind, never content.
 */

export type NotificationRecord = {
  id: string;
  /** A `NotificationKind` of the agent package (wire value). */
  kind: string;
  sessionId: string | null;
  /** The de-duplication key: the ask id for a waiting kind, the session id for a turn kind. */
  subject: string;
  createdAt: Date;
  seenAt: Date | null;
  dismissedAt: Date | null;
};

export type NotificationListOptions = {
  /** Default false: only rows that are not seen yet. */
  includeSeen?: boolean;
  limit: number;
};

export interface INotificationRepository {
  /** Inserts the row; false (and no change) when the id exists already. */
  add(record: NotificationRecord): Promise<boolean>;
  get(id: string): Promise<NotificationRecord | null>;
  /** The unseen, undismissed row of `(kind, subject)`, or null. */
  findUnseen(kind: string, subject: string): Promise<NotificationRecord | null>;
  /** Not dismissed, newest first. */
  list(options: NotificationListOptions): Promise<NotificationRecord[]>;
  unseenCount(): Promise<number>;
  /** Sets `seen_at` on the given rows still unseen (all unseen rows when `ids` is null); returns the rows it changed. */
  markSeen(ids: readonly string[] | null, at: Date): Promise<NotificationRecord[]>;
  /** Sets `dismissed_at` (and `seen_at` when unseen); the row it changed, or null when missing or already dismissed. */
  dismiss(id: string, at: Date): Promise<NotificationRecord | null>;
}
