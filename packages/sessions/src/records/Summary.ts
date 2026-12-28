import { newId } from "@agent-harness/core/Authoring";
import type { Init } from "./Init";

export const SummaryTrigger = {
  Tokens: "tokens",
  Manual: "manual",
  Cadence: "cadence",
} as const;
export type SummaryTrigger = (typeof SummaryTrigger)[keyof typeof SummaryTrigger];

export const TurnCursorKind = {
  Message: "message",
  Turn: "turn",
} as const;

/** How far into a turn some work went: up to one message of a running turn, or the whole turn. `null` is none. */
export type TurnCursor =
  | { readonly kind: typeof TurnCursorKind.Message; readonly messageId: string }
  | { readonly kind: typeof TurnCursorKind.Turn };

/**
 * One row per turn: its summary and its memory extraction. `content` is empty when there is no summary.
 * `throughMessageId` null means the summary covers the whole turn. `timelineId` is where the row was made; readers select by turn.
 */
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
  throughMessageId: string | null;
  extracted: TurnCursor | null;
  memoryIds: readonly string[];
  createdAt: Date | null;
};

export function newSessionTurnSummary(
  init: Init<SessionTurnSummary, "turnId" | "timelineId" | "sessionId" | "tenant" | "content" | "producedBy">,
): SessionTurnSummary {
  return { id: newId(), tokenCount: 0, replacedTokenCount: 0, throughMessageId: null, extracted: null, memoryIds: [], createdAt: null, ...init };
}

/** One write to the row of a turn. The two parts apply independently. */
export type TurnSummaryWrite = {
  readonly turnId: string;
  readonly timelineId: string;
  readonly sessionId: string;
  readonly tenant: string;
  /** The id of the row when this write makes it. */
  readonly id?: string;
  readonly summary?: {
    readonly content: string;
    readonly producedBy: string;
    /** Null or absent: the whole turn. */
    readonly throughMessageId?: string | null;
    readonly tokenCount?: number;
    readonly replacedTokenCount?: number;
  };
  readonly extraction?: { readonly through: TurnCursor; readonly memoryIds: readonly string[] };
};

const summaryCursorOf = (content: string, throughMessageId: string | null): TurnCursor | null => {
  if (content === "") return null;
  return throughMessageId === null ? { kind: TurnCursorKind.Turn } : { kind: TurnCursorKind.Message, messageId: throughMessageId };
};

function advances(held: TurnCursor | null, next: TurnCursor, sequenceOf: (messageId: string) => number | undefined): boolean {
  if (held?.kind === TurnCursorKind.Turn) return false;
  if (next.kind === TurnCursorKind.Turn) return true;
  const at = sequenceOf(next.messageId);
  if (at === undefined) throw new Error(`message ${next.messageId} is not on the turn: a turn cursor cannot point at it`);
  const before = held === null ? undefined : sequenceOf(held.messageId);
  return before === undefined || at > before;
}

/**
 * The columns a write changes. Cursors only move forward, so a whole-turn summary is never replaced.
 * `sequenceOf` orders the messages of the turn.
 */
export function turnSummaryChanges(
  held: SessionTurnSummary,
  write: TurnSummaryWrite,
  sequenceOf: (messageId: string) => number | undefined,
): Partial<SessionTurnSummary> {
  const changes: Partial<SessionTurnSummary> = {};
  const summary = write.summary;
  if (summary !== undefined && summary.content !== "") {
    const through = summary.throughMessageId ?? null;
    if (advances(summaryCursorOf(held.content, held.throughMessageId), summaryCursorOf(summary.content, through)!, sequenceOf)) {
      Object.assign(changes, {
        content: summary.content,
        throughMessageId: through,
        producedBy: summary.producedBy,
        tokenCount: summary.tokenCount ?? 0,
        replacedTokenCount: summary.replacedTokenCount ?? 0,
      });
    }
  }
  const extraction = write.extraction;
  if (extraction !== undefined) {
    if (advances(held.extracted, extraction.through, sequenceOf)) changes.extracted = extraction.through;
    const memoryIds = [...new Set([...held.memoryIds, ...extraction.memoryIds])];
    if (memoryIds.length > held.memoryIds.length) changes.memoryIds = memoryIds;
  }
  return changes;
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
  /** The last covered message when the newest covered turn was still running; null: every covered turn is covered whole. */
  throughMessageId: string | null;
  createdAt: Date | null;
};

export function newSessionSummary(
  init: Init<
    SessionSummary,
    "sessionId" | "timelineId" | "throughTurnId" | "revision" | "trigger" | "content" | "producedBy"
  >,
): SessionSummary {
  return { id: newId(), tokenCount: 0, replacedTokenCount: 0, turnsCovered: 0, coveredTurnIds: [], kept: { messages: 0 }, skills: [], throughMessageId: null, createdAt: null, ...init };
}
