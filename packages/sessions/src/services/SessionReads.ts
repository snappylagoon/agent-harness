/**
 * Reading a session's record: `listTimelines`, `listTurns`, `getTurn`, `getTranscript`.
 *
 * What a controller needs to show a session: its branches, the turns on one, a turn with its messages and tool calls,
 * and a branch's whole transcript a page of turns at a time. They read what `hydrate` reads, so the transcript a person
 * is shown and the history the loop is handed are one definition. Someone else's session is not found, so its existence
 * is not leaked.
 *
 * A transcript is paged by **whole turns** (`afterDepth`, `limit`): a turn is the unit the record is written in, and a
 * page that cut one in two would show a tool call without its result.
 */

import type { AiCaller } from "@agent-harness/core/Caller";
import { SessionAction } from "../Access";
import { SessionNotFound } from "../Errors";
import { type TurnSeparator, separatorsOfTurn } from "../Separators";
import type { SessionMessage, SessionTimeline, SessionToolCall, SessionTurn } from "../records";
import { loadSession, requireIntRange, timelineOf } from "./Support";
import type { SessionEnv } from "./Support";

export type ListTimelinesInput = { readonly caller: AiCaller; readonly sessionId: string };

export type ListTimelinesOutput = {
  /** Oldest first: the root, then each branch as it was made. */
  readonly items: readonly SessionTimeline[];
  readonly activeTimelineId: string | null;
};

export async function listTimelines(env: SessionEnv, input: ListTimelinesInput): Promise<ListTimelinesOutput> {
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View });
  // The repository orders them: oldest first.
  return { items: await env.uow.timelines.ofSession(session.id), activeTimelineId: session.activeTimelineId };
}

export type ListTurnsInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  /** The branch; the session's active one when left out. */
  readonly timelineId?: string | null;
};

export type ListTurnsOutput = {
  readonly timeline: SessionTimeline;
  /** In order, by depth. */
  readonly items: readonly SessionTurn[];
};

export async function listTurns(env: SessionEnv, input: ListTurnsInput): Promise<ListTurnsOutput> {
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View });
  const timeline = await timelineOf(env, session, input.timelineId);
  return { timeline, items: await env.uow.turns.onTimeline(timeline.id) };
}

export type TranscriptTurn = {
  readonly turn: SessionTurn;
  /** By `sequence`: the whole turn, step records included. */
  readonly messages: readonly SessionMessage[];
  readonly toolCalls: readonly SessionToolCall[];
  /** What changed since the previous turn of the timeline (`Separators.ts`): drawn before the turn, never part of it. */
  readonly separators: readonly TurnSeparator[];
};

export type GetTurnInput = { readonly caller: AiCaller; readonly sessionId: string; readonly turnId: string };

function transcriptTurn(turn: SessionTurn, messages: readonly SessionMessage[], toolCalls: readonly SessionToolCall[]): TranscriptTurn {
  const ordered = [...messages].sort((a, b) => a.sequence - b.sequence);
  return { turn, messages: ordered, toolCalls, separators: separatorsOfTurn(turn) };
}

export async function getTurn(env: SessionEnv, input: GetTurnInput): Promise<TranscriptTurn> {
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View });
  const turn = await env.uow.turns.get(input.turnId);
  if (turn === null || turn.sessionId !== session.id) {
    throw new SessionNotFound("turn_not_found", `no turn ${input.turnId} in this session`);
  }
  return transcriptTurn(turn, await env.uow.messages.ofTurns([turn.id]), await env.uow.toolCalls.ofTurn(turn.id));
}

export type GetTranscriptInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly timelineId?: string | null;
  /** The last depth already read; 0 (the default) starts at the first turn. */
  readonly afterDepth?: number;
  /** Turns in a page: 1 to 200; 20 when left out. */
  readonly limit?: number;
};

export type GetTranscriptOutput = {
  readonly timeline: SessionTimeline;
  readonly items: readonly TranscriptTurn[];
  /** Pass it as `afterDepth` for the next page; null at the end. */
  readonly nextAfterDepth: number | null;
};

export async function getTranscript(env: SessionEnv, input: GetTranscriptInput): Promise<GetTranscriptOutput> {
  const afterDepth = input.afterDepth ?? 0;
  const limit = input.limit ?? 20;
  requireIntRange("afterDepth", afterDepth, 0);
  requireIntRange("limit", limit, 1, 200);
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View });
  const timeline = await timelineOf(env, session, input.timelineId);
  // the page is cut in the database (two reads), then the messages and the calls of all its turns are one read each
  const { turns: page, more } = await env.uow.turns.onTimelinePage(timeline.id, { afterDepth, limit });
  const ids = page.map((turn) => turn.id);
  const messagesOf = new Map<string, SessionMessage[]>(ids.map((id) => [id, []]));
  for (const stored of await env.uow.messages.ofTurns(ids)) {
    messagesOf.get(stored.turnId)?.push(stored);
  }
  const callsOf = new Map<string, SessionToolCall[]>(ids.map((id) => [id, []]));
  for (const call of await env.uow.toolCalls.ofTurns(ids)) {
    callsOf.get(call.turnId)?.push(call);
  }
  const items = page.map((turn) => transcriptTurn(turn, messagesOf.get(turn.id) ?? [], callsOf.get(turn.id) ?? []));
  const last = page[page.length - 1];
  return { timeline, items, nextAfterDepth: more && last !== undefined ? last.depth : null };
}
