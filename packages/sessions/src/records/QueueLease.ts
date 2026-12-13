import { newId } from "@agent-harness/core";
import type { Init } from "./Init";

/**
 * The edit lease of a queued message: the lock a person takes to change its text in place (docs/AGENT_SESSIONS.md, "Editing a
 * queued message").
 *
 * A session has at most one (`sessionId` is unique): while a lease is live the queue is **held**, so the drain does not start
 * the next turn (it might take the message being edited). A lease has a time limit (`queue.editLeaseSeconds`): one past its
 * `expiresAt` holds nothing, is refused at commit, and is removed by whichever drain, begin or sweep meets it. `id` is the lease id
 * the holder was given and must show to renew, commit or cancel; `holder` is the caller that took it (what a second client
 * shows as "being edited by").
 */
export type SessionQueueLease = {
  /** The lease id. */
  id: string;
  sessionId: string;
  requestId: string;
  /** The caller's id. */
  holder: string;
  expiresAt: Date;
  createdAt: Date | null;
};

export function newSessionQueueLease(init: Init<SessionQueueLease, "sessionId" | "requestId" | "holder" | "expiresAt">): SessionQueueLease {
  return { id: newId(), createdAt: null, ...init };
}

/** A live edit lease as a reader sees it: which request, who holds it, until when. Never the lease id: that is the holder's. */
export type QueueLeaseView = {
  readonly requestId: string;
  readonly holder: string;
  readonly expiresAt: Date;
};

/** How an edit lease ended: what `request.edit_ended` says. */
export const QueueEditOutcome = {
  Committed: "committed",
  Cancelled: "cancelled",
  Expired: "expired",
} as const;
export type QueueEditOutcome = (typeof QueueEditOutcome)[keyof typeof QueueEditOutcome];
