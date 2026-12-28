import { newId } from "@agent-harness/core/Authoring";
import type { Init } from "./Init";

export const SummaryTrigger = {
  Tokens: "tokens",
  Manual: "manual",
  Cadence: "cadence",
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

/** The kept tail of a checkpoint: how many of the newest messages of the covered turns stay verbatim. */
export type SummaryKept = { readonly messages: number };

/**
 * An immutable checkpoint of one timeline. It covers the turns in `coveredTurnIds`; `throughTurnId` is the newest of them.
 * Rows stored before these fields existed read back with empty defaults.
 */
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
  coveredTurnIds: readonly string[];
  kept: SummaryKept;
  skills: readonly string[];
  createdAt: Date | null;
};

export function newSessionSummary(
  init: Init<
    SessionSummary,
    "sessionId" | "timelineId" | "throughTurnId" | "revision" | "trigger" | "content" | "producedBy"
  >,
): SessionSummary {
  return { id: newId(), tokenCount: 0, replacedTokenCount: 0, turnsCovered: 0, coveredTurnIds: [], kept: { messages: 0 }, skills: [], createdAt: null, ...init };
}
