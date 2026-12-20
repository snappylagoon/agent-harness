
export type NotificationRecord = {
  id: string;
  kind: string;
  sessionId: string | null;
  subject: string;
  createdAt: Date;
  seenAt: Date | null;
  dismissedAt: Date | null;
};

export type NotificationRecipientRecord = {
  notificationId: string;
  personId: string;
  seenAt: Date | null;
  dismissedAt: Date | null;
};

export type NotificationPreferenceRecord = {
  personId: string;
  kind: string;
  channel: string;
  enabled: boolean;
};

export type NotificationListOptions = {
  includeSeen?: boolean;
  limit: number;
};

export interface INotificationRepository {
  add(record: NotificationRecord): Promise<boolean>;
  get(id: string): Promise<NotificationRecord | null>;
  findUnseen(kind: string, subject: string): Promise<NotificationRecord | null>;
  list(options: NotificationListOptions): Promise<NotificationRecord[]>;
  unseenCount(): Promise<number>;
  markSeen(ids: readonly string[] | null, at: Date): Promise<NotificationRecord[]>;
  dismiss(id: string, at: Date): Promise<NotificationRecord | null>;

  addRecipients(notificationId: string, personIds: readonly string[]): Promise<void>;
  listForPerson(personId: string, options: NotificationListOptions): Promise<NotificationRecord[]>;
  unseenCountFor(personId: string): Promise<number>;
  markSeenFor(personId: string, ids: readonly string[] | null, at: Date): Promise<NotificationRecord[]>;
  dismissFor(personId: string, id: string, at: Date): Promise<NotificationRecord | null>;
  findUnseenFor(personId: string, kind: string, subject: string): Promise<NotificationRecord | null>;
  getPreferences(personId: string): Promise<NotificationPreferenceRecord[]>;
  setPreferences(personId: string, rows: readonly Omit<NotificationPreferenceRecord, "personId">[]): Promise<void>;
}
