import { newId } from "@agent-harness/core/Authoring";
import type { Init } from "./Init";

export type SessionQueueLease = {
  id: string;
  sessionId: string;
  requestId: string;
  holder: string;
  expiresAt: Date;
  createdAt: Date | null;
};

export function newSessionQueueLease(init: Init<SessionQueueLease, "sessionId" | "requestId" | "holder" | "expiresAt">): SessionQueueLease {
  return { id: newId(), createdAt: null, ...init };
}

export type QueueLeaseView = {
  readonly requestId: string;
  readonly holder: string;
  readonly expiresAt: Date;
};

export const QueueEditOutcome = {
  Committed: "committed",
  Cancelled: "cancelled",
  Expired: "expired",
} as const;
export type QueueEditOutcome = (typeof QueueEditOutcome)[keyof typeof QueueEditOutcome];
