import { AiJobState } from "@agent-harness/agent/tools/Jobs";
import { newId } from "@agent-harness/core/Ids";
import type { Init } from "./Init";

/**
 * A background job the session layer stores (docs/JOBS_AND_SUBAGENT_SESSIONS.md, section 3): work a tool started in a turn
 * that outlives the call, and often the turn. The state is the port's (`AiJobState`).
 *
 * A job is written `running` when it starts, closed once when its work ends (or when its process is found gone: `lost`),
 * and then delivered once to the conversation (`delivery`).
 */

/** How a job's end reached the conversation. */
export const SessionJobDelivery = {
  /** Said into the origin turn, which was still running. */
  Steered: "steered",
  /** A new turn that continues the origin turn (`SessionTurn.continuesTurnId`). */
  Continuation: "continuation",
  /** A new turn triggered by the job: later turns existed. */
  NewTurn: "new_turn",
  /** It could not be delivered (the session is gone, or cannot run): recorded, never thrown into the job. */
  None: "none",
} as const;
export type SessionJobDelivery = (typeof SessionJobDelivery)[keyof typeof SessionJobDelivery];

export type SessionJob = {
  /** `j_` and 12 hex digits. */
  id: string;
  sessionId: string;
  /** The origin turn: the one whose call started the job. */
  turnId: string;
  /** The loop's id of the call that started it. */
  callId: string;
  tool: string;
  state: AiJobState;
  /** Who started it: the caller of the origin turn, and of the message that delivers its end. */
  callerId: string | null;
  output: string | null;
  error: string | null;
  /** A sub-agent job's session. */
  childSessionId: string | null;
  startedAt: Date;
  finishedAt: Date | null;
  /** Set in the transaction that claims the delivery: once. */
  deliveredAt: Date | null;
  delivery: SessionJobDelivery | null;
  /** The turn the delivery made (a continuation or a new turn) or steered into. */
  deliveredTurnId: string | null;
  /** The process that runs it: the one that can cancel it. */
  workerId: string | null;
};

/** A job id: short enough for a model to repeat. */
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

/**
 * How long a delivery's claim (`deliveredAt`) holds before it is taken as abandoned: a deliverer that claimed the job, committed the
 * claim and died before it recorded the delivery leaves `deliveredAt` set and `delivery` null; after this the job is undelivered
 * again, and the sweep (`recoverLostJobs`) delivers it. A delivery that does not commit leaves no message and no turn (the idempotency
 * key `job:<id>` makes a second attempt of one that did commit a no-op), so a retry never delivers twice.
 */
export const DELIVERY_LEASE_SECONDS = 300;

/**
 * Job results that arrive together make one turn: a result delivered to an idle session starts a pending turn, and a result of the
 * same session delivered while that turn is still pending, and no older than this, is appended to its message instead of starting
 * another (`deliverInto`). Each job keeps its own claim and its own recorded delivery.
 */
export const JOB_BATCH_WINDOW_SECONDS = 2;

/** Where a closed job's delivery stands, derived from the columns by `sessionJobDeliveryState` and nowhere else. */
export const SessionJobDeliveryState = {
  /** Nobody holds it: never claimed, or the claim's lease lapsed. */
  Undelivered: "undelivered",
  /** A deliverer holds it, its lease still running. */
  Claimed: "claimed",
  /** Recorded: `delivery` says how (`none` when it could not be delivered). */
  Delivered: "delivered",
} as const;
export type SessionJobDeliveryState = (typeof SessionJobDeliveryState)[keyof typeof SessionJobDeliveryState];

/** The delivery state at `now`: one function over `deliveredAt`, `delivery` and the lease. */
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

/** The newest `deliveredAt` that a claim may be taken over from at `now`: older or equal means the lease lapsed. */
export function deliveryLeaseCutoff(now: Date): Date {
  return new Date(now.getTime() - DELIVERY_LEASE_SECONDS * 1000);
}
