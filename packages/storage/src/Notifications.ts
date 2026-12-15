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

/** One person's state on one notification (`notification_recipients`). */
export type NotificationRecipientRecord = {
  notificationId: string;
  personId: string;
  seenAt: Date | null;
  dismissedAt: Date | null;
};

/** One person's choice for a `(kind, channel)` (`notification_preferences`). */
export type NotificationPreferenceRecord = {
  personId: string;
  kind: string;
  channel: string;
  enabled: boolean;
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

  /*
   * Per-person state. A row that has recipient rows is visible only to those people, each with their own `seenAt` and
   * `dismissedAt`; a row with none (written before recipients existed) is visible to everyone with the row's own state.
   */
  /** Inserts a recipient row per person, idempotent: a replay creates no second row. */
  addRecipients(notificationId: string, personIds: readonly string[]): Promise<void>;
  /** Not dismissed by `personId`, newest first, each record carrying that person's `seenAt` and `dismissedAt`. */
  listForPerson(personId: string, options: NotificationListOptions): Promise<NotificationRecord[]>;
  unseenCountFor(personId: string): Promise<number>;
  /** Sets that person's `seenAt` on the given rows still unseen for them (all when `ids` is null); returns the records it changed. */
  markSeenFor(personId: string, ids: readonly string[] | null, at: Date): Promise<NotificationRecord[]>;
  /** Sets that person's `dismissedAt` (and `seenAt` when unseen); the record it changed, or null when not visible or already dismissed. */
  dismissFor(personId: string, id: string, at: Date): Promise<NotificationRecord | null>;
  /** The row of `(kind, subject)` unseen and undismissed for that person, or null: the de-duplication key is `(kind, subject, person)`. */
  findUnseenFor(personId: string, kind: string, subject: string): Promise<NotificationRecord | null>;
  getPreferences(personId: string): Promise<NotificationPreferenceRecord[]>;
  /** Upserts the given rows of that person (rows not given are left as they are). */
  setPreferences(personId: string, rows: readonly Omit<NotificationPreferenceRecord, "personId">[]): Promise<void>;
}
