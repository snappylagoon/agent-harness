/**
 * The edit lease of a queue as the drain and the queue services read it: held, expired, or none.
 *
 * `QueueDrain.ts` must not start a turn while a person is editing a queued message (it might take it), and `SessionQueueEdit.ts`
 * is what takes and ends the lease. They share this: `leaseState` reads the session's lease against the clock, and
 * `releaseLease` removes it and tells the host. Nothing here commits.
 */

import { newId } from "@agent-harness/core";
import { type QueueEvent, SessionEventKind } from "../Events";
import { QueueEditOutcome, type SessionQueueLease } from "../records";
import type { SessionEnv } from "./Support";

/** What the session's lease is right now: a three-way state, never a flag. */
export const LeaseKind = {
  /** No lease: the queue drains. */
  None: "none",
  /** A lease within its time: the drain is held. */
  Held: "held",
  /** A lease past its time: it holds nothing, and is removed by whoever meets it. */
  Expired: "expired",
} as const;
export type LeaseKind = (typeof LeaseKind)[keyof typeof LeaseKind];

export type LeaseState =
  | { readonly kind: typeof LeaseKind.None }
  | { readonly kind: typeof LeaseKind.Held; readonly lease: SessionQueueLease }
  | { readonly kind: typeof LeaseKind.Expired; readonly lease: SessionQueueLease };

export async function leaseState(env: SessionEnv, sessionId: string): Promise<LeaseState> {
  const lease = await env.uow.queueLeases.ofSession(sessionId);
  if (lease === null) {
    return { kind: LeaseKind.None };
  }
  return lease.expiresAt.getTime() > env.clock.now().getTime() ? { kind: LeaseKind.Held, lease } : { kind: LeaseKind.Expired, lease };
}

/** A queue event without the fields `announce` fills (distributed over the union, so each kind keeps its own). */
type Announced<E> = E extends QueueEvent ? Omit<E, "id" | "sessionId" | "at"> : never;

/** Tell the host what the queue editor did (after it is stored in the unit; a host that streams it sends it once the unit commits). */
export function announce(env: SessionEnv, sessionId: string, event: Announced<QueueEvent>): void {
  if (env.onQueueEvent !== null) {
    env.onQueueEvent({ id: newId(), sessionId, at: env.clock.now(), ...event } as QueueEvent);
  }
}

/** Remove the session's lease and say how it ended. */
export async function releaseLease(env: SessionEnv, lease: SessionQueueLease, outcome: QueueEditOutcome): Promise<void> {
  await env.uow.queueLeases.delete(lease.sessionId);
  announce(env, lease.sessionId, { kind: SessionEventKind.RequestEditEnded, requestId: lease.requestId, outcome });
}
