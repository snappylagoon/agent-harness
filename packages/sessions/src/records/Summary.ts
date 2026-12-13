import { newId } from "@agent-harness/core/Ids";
import type { Init } from "./Init";

/** Written about the record: the two summaries. Safe to regenerate, never the source of truth. */
export const SummaryTrigger = {
  /** The graph's `Summarize` node found the conversation over its threshold. */
  Tokens: "tokens",
  /** Someone asked for it. */
  Manual: "manual",
} as const;
export type SummaryTrigger = (typeof SummaryTrigger)[keyof typeof SummaryTrigger];

/** One turn condensed, per timeline: the same turn can be summarised differently on two branches. */
export type SessionTurnSummary = {
  turnId: string;
  timelineId: string;
  /** The turn's session and tenant, copied when it is written: a search filters on them without a join. */
  sessionId: string;
  tenant: string;
  content: string;
  /** A model address, or heuristic. */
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

/** The session so far, as a rolling rollup: each revision supersedes the last. */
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
