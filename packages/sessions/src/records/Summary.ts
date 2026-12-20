import { newId } from "@agent-harness/core/Ids";
import type { Init } from "./Init";

export const SummaryTrigger = {
  Tokens: "tokens",
  Manual: "manual",
} as const;
export type SummaryTrigger = (typeof SummaryTrigger)[keyof typeof SummaryTrigger];

export type SessionTurnSummary = {
  turnId: string;
  timelineId: string;
  sessionId: string;
  tenant: string;
  content: string;
  producedBy: string;
  id: string;
  tokenCount: number;
  replacedTokenCount: number;
  createdAt: Date | null;
};

export function newSessionTurnSummary(
  init: Init<SessionTurnSummary, "turnId" | "timelineId" | "sessionId" | "tenant" | "content" | "producedBy">,
): SessionTurnSummary {
  return { id: newId(), tokenCount: 0, replacedTokenCount: 0, createdAt: null, ...init };
}

export type SessionSummary = {
  sessionId: string;
  timelineId: string;
  throughTurnId: string;
  revision: number;
  trigger: SummaryTrigger;
  content: string;
  producedBy: string;
  id: string;
  tokenCount: number;
  replacedTokenCount: number;
  turnsCovered: number;
  createdAt: Date | null;
};

export function newSessionSummary(
  init: Init<
    SessionSummary,
    "sessionId" | "timelineId" | "throughTurnId" | "revision" | "trigger" | "content" | "producedBy"
  >,
): SessionSummary {
  return { id: newId(), tokenCount: 0, replacedTokenCount: 0, turnsCovered: 0, createdAt: null, ...init };
}
