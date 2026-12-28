import { newId } from "@agent-harness/core/Authoring";
import type { Init } from "./Init";


export const SessionApprovalState = {
  Pending: "pending",
  Answered: "answered",
  Expired: "expired",
  Canceled: "canceled",
} as const;
export type SessionApprovalState = (typeof SessionApprovalState)[keyof typeof SessionApprovalState];

export type SessionApprovalAsk = {
  id: string;
  askId: string;
  rootSessionId: string;
  raisedSessionId: string;
  raisedTurnId: string;
  path: string[];
  tool: string;
  toolInput: Record<string, unknown>;
  title: string;
  description: string;
  callerId: string | null;
  state: SessionApprovalState;
  answer: Record<string, unknown> | null;
  answeredBy: string | null;
  createdAt: Date;
  expiresAt: Date | null;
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
