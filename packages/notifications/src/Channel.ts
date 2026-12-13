/** A way a notification reaches a person. The inbox is built in; the OS notice is shown by the one client the event names; a webhook channel registers here (E6). */

import type { NotificationKind } from "@agent-harness/agent";

export const ChannelId = {
  Inbox: "inbox",
  Os: "os",
  Webhook: "webhook",
} as const;
export type ChannelId = (typeof ChannelId)[keyof typeof ChannelId];

/** What a channel gets: ids, the kind and its fixed title. No content. */
export type Notification = {
  id: string;
  kind: NotificationKind;
  title: string;
  sessionId: string | null;
  subject: string;
  createdAt: Date;
};

export interface Channel {
  /** A `ChannelId`, or the id of an extra channel (`webhook`). */
  id: string;
  deliver(notification: Notification): Promise<void>;
}
