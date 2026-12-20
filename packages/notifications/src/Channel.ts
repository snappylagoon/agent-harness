
import type { NotificationKind } from "@agent-harness/agent";

export const ChannelId = {
  Inbox: "inbox",
  Os: "os",
  Webhook: "webhook",
} as const;
export type ChannelId = (typeof ChannelId)[keyof typeof ChannelId];

export type Notification = {
  id: string;
  kind: NotificationKind;
  title: string;
  sessionId: string | null;
  subject: string;
  createdAt: Date;
};

export interface Channel {
  id: string;
  deliver(notification: Notification): Promise<void>;
}
