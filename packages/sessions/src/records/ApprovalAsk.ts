import { newId } from "@agent-harness/core/Ids";
import type { Init } from "./Init";

/**
 * An approval a sub-agent raised that moves up the chain of parent sessions to the origin session
 * (docs/JOBS_AND_SUBAGENT_SESSIONS.md, section 2).
 *
 * It is written `pending` when the sub-agent's turn asks, closed once (answered, expired or canceled), and read by whoever
 * lists the pending asks of a session or answers one: in any process. `path` is the session ids from the root (the session
 * with no parent) down to `raisedSessionId`, so the ask belongs to every session on it.
 */

export const SessionApprovalState = {
  Pending: "pending",
  Answered: "answered",
  /** Nobody answered by `expiresAt`. */
  Expired: "expired",
  /** The turn that asked ended or was cancelled first. */
  Canceled: "canceled",
} as const;
export type SessionApprovalState = (typeof SessionApprovalState)[keyof typeof SessionApprovalState];

export type SessionApprovalAsk = {
  /** The record's own id (an agent's ask id is only unique within its run). */
  id: string;
  /** The agent's ask id: the call's, for a tool approval. */
  askId: string;
  /** The origin session: the end of the chain. */
  rootSessionId: string;
  /** The sub-agent's session that holds the ask. */
  raisedSessionId: string;
  raisedTurnId: string;
  /** Session ids, root first, ending with `raisedSessionId`. */
  path: string[];
  /** The tool the approval is for (`question` for a model's question). */
  tool: string;
  /** The exact input being approved. */
  toolInput: Record<string, unknown>;
  title: string;
  description: string;
  callerId: string | null;
  state: SessionApprovalState;
  /** The `AiAnswer` (JSON) once answered; null otherwise. */
  answer: Record<string, unknown> | null;
  answeredBy: string | null;
  createdAt: Date;
  /** After this a sweep expires it; null waits for ever (or until its turn ends). */
  expiresAt: Date | null;
  /** When it left `pending`, whichever way. */
  answeredAt: Date | null;
};

export function newSessionApprovalAsk(
  init: Init<SessionApprovalAsk, "askId" | "rootSessionId" | "raisedSessionId" | "raisedTurnId" | "path" | "tool" | "createdAt">,
): SessionApprovalAsk {
  return {
    id: newId(),
    toolInput: {},
    title: "",
    description: "",
    callerId: null,
    state: SessionApprovalState.Pending,
    answer: null,
    answeredBy: null,
    expiresAt: null,
    answeredAt: null,
    ...init,
  };
}
