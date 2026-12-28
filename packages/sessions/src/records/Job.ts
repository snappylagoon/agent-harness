import { AiJobState } from "@agent-harness/agent/tools/Jobs";
import { newId } from "@agent-harness/core/Authoring";
import type { Init } from "./Init";


export const SessionJobDelivery = {
  Steered: "steered",
  Continuation: "continuation",
  NewTurn: "new_turn",
  None: "none",
} as const;
export type SessionJobDelivery = (typeof SessionJobDelivery)[keyof typeof SessionJobDelivery];

export type SessionJob = {
  id: string;
  sessionId: string;
  turnId: string;
  callId: string;
  tool: string;
  state: AiJobState;
  callerId: string | null;
  output: string | null;
  error: string | null;
  childSessionId: string | null;
  startedAt: Date;
  finishedAt: Date | null;
  deliveredAt: Date | null;
  delivery: SessionJobDelivery | null;
  deliveredTurnId: string | null;
  workerId: string | null;
};

export function newJobId(): string {
  return `j_${newId().replaceAll("-", "").slice(0, 12)}`;
}

export function newSessionJob(init: Init<SessionJob, "sessionId" | "turnId" | "callId" | "tool" | "startedAt">): SessionJob {
  return {
    id: newJobId(),
    state: AiJobState.Running,
    callerId: null,
    output: null,
    error: null,
    childSessionId: null,
    finishedAt: null,
    deliveredAt: null,
    delivery: null,
    deliveredTurnId: null,
    workerId: null,
    ...init,
  };
}

export const DELIVERY_LEASE_SECONDS = 300;

export const JOB_BATCH_WINDOW_SECONDS = 2;

export const SessionJobDeliveryState = {
  Undelivered: "undelivered",
  Claimed: "claimed",
  Delivered: "delivered",
} as const;
export type SessionJobDeliveryState = (typeof SessionJobDeliveryState)[keyof typeof SessionJobDeliveryState];

export function sessionJobDeliveryState(job: Pick<SessionJob, "deliveredAt" | "delivery">, now: Date): SessionJobDeliveryState {
  if (job.delivery !== null) {
    return SessionJobDeliveryState.Delivered;
  }
  if (job.deliveredAt === null) {
    return SessionJobDeliveryState.Undelivered;
  }
  return job.deliveredAt.getTime() + DELIVERY_LEASE_SECONDS * 1000 > now.getTime()
    ? SessionJobDeliveryState.Claimed
    : SessionJobDeliveryState.Undelivered;
}

export function deliveryLeaseCutoff(now: Date): Date {
  return new Date(now.getTime() - DELIVERY_LEASE_SECONDS * 1000);
}
