
import { newId } from "@agent-harness/core";
import { type QueueEvent, SessionEventKind } from "../Events";
import { QueueEditOutcome, type SessionQueueLease } from "../records";
import type { SessionEnv } from "./Support";

export const LeaseKind = {
  None: "none",
  Held: "held",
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

type Announced<E> = E extends QueueEvent ? Omit<E, "id" | "sessionId" | "at"> : never;

export function announce(env: SessionEnv, sessionId: string, event: Announced<QueueEvent>): void {
  if (env.onQueueEvent !== null) {
    env.onQueueEvent({ id: newId(), sessionId, at: env.clock.now(), ...event } as QueueEvent);
  }
}

export async function releaseLease(env: SessionEnv, lease: SessionQueueLease, outcome: QueueEditOutcome): Promise<void> {
  await env.uow.queueLeases.delete(lease.sessionId);
  announce(env, lease.sessionId, { kind: SessionEventKind.RequestEditEnded, requestId: lease.requestId, outcome });
}
