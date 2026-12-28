
import type { AiCaller } from "@agent-harness/core/Authoring";
import { SessionAction } from "../Access";
import { SessionNotFound } from "../Errors";
import { type TurnSeparator, separatorsOfTurn } from "../Separators";
import type { SessionMessage, SessionTimeline, SessionToolCall, SessionTurn } from "../records";
import { loadSession, requireIntRange, timelineOf } from "./Support";
import type { SessionEnv } from "./Support";
import { transcriptWindows } from "./TranscriptWindows";

export type ListTimelinesInput = { readonly caller: AiCaller; readonly sessionId: string };

export type ListTimelinesOutput = {
  readonly items: readonly SessionTimeline[];
  readonly activeTimelineId: string | null;
};

export async function listTimelines(env: SessionEnv, input: ListTimelinesInput): Promise<ListTimelinesOutput> {
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View });
  return { items: await env.uow.timelines.ofSession(session.id), activeTimelineId: session.activeTimelineId };
}

export type ListTurnsInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly timelineId?: string | null;
  readonly afterDepth?: number;
  readonly limit?: number;
};

export type ListTurnsOutput = {
  readonly nextAfterDepth?: number | null;
  readonly timeline: SessionTimeline;
  readonly items: readonly SessionTurn[];
};

export async function listTurns(env: SessionEnv, input: ListTurnsInput): Promise<ListTurnsOutput> {
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View });
  const timeline = await timelineOf(env, session, input.timelineId);
  if (input.limit === undefined && input.afterDepth === undefined) {
    return { timeline, items: await env.uow.turns.onTimeline(timeline.id) };
  }
  const afterDepth = input.afterDepth ?? 0;
  const limit = input.limit ?? 20;
  requireIntRange("afterDepth", afterDepth, 0);
  requireIntRange("limit", limit, 1, 200);
  const { turns, more } = await env.uow.turns.onTimelinePage(timeline.id, { afterDepth, limit });
  return { timeline, items: turns, nextAfterDepth: more ? turns.at(-1)!.depth : null };
}

export type TranscriptTurn = {
  readonly turn: SessionTurn;
  readonly messages: readonly SessionMessage[];
  readonly toolCalls: readonly SessionToolCall[];
  readonly separators: readonly TurnSeparator[];
  /** Set when only part of the turn was read: `messages` then also holds context that is not part of the page. */
  readonly window?: { readonly messageIds: readonly string[]; readonly olderBeforeSequence: number | null };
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

export type ListTurnMessagesInput = GetTurnInput & { readonly beforeSequence?: number | null; readonly limit?: number };

/** One page of a turn's messages, read backwards: the newest `limit` below `beforeSequence`, in reading order. */
export async function listTurnMessages(env: SessionEnv, input: ListTurnMessagesInput): Promise<TranscriptTurn> {
  const limit = input.limit ?? 50;
  requireIntRange("limit", limit, 1, 200);
  const beforeSequence = input.beforeSequence ?? null;
  if (beforeSequence !== null) requireIntRange("beforeSequence", beforeSequence, 0);
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View });
  const turn = await env.uow.turns.get(input.turnId);
  if (turn === null || turn.sessionId !== session.id) {
    throw new SessionNotFound("turn_not_found", `no turn ${input.turnId} in this session`);
  }
  const [page] = await transcriptWindows(env, [turn], { limit, beforeSequence, withOpening: false });
  return page!;
}

export type GetToolResultsInput = GetTurnInput & { readonly toolUseIds: readonly string[] };

export type ToolResultItem = { readonly toolUseId: string; readonly output: string; readonly isError: boolean };

/** The whole results of some tool calls of a turn: what a lean transcript read clipped. Reads the call rows only. */
export async function getToolResults(env: SessionEnv, input: GetToolResultsInput): Promise<readonly ToolResultItem[]> {
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View });
  const turn = await env.uow.turns.get(input.turnId);
  if (turn === null || turn.sessionId !== session.id) {
    throw new SessionNotFound("turn_not_found", `no turn ${input.turnId} in this session`);
  }
  const items: ToolResultItem[] = [];
  for (const stored of await env.uow.toolCalls.byToolUseIds(turn.id, input.toolUseIds)) {
    const result = stored.call.result as { readonly output?: unknown; readonly isError?: unknown } | null | undefined;
    if (result === null || result === undefined) continue;
    items.push({ toolUseId: stored.toolUseId, output: typeof result.output === "string" ? result.output : JSON.stringify(result.output ?? null), isError: result.isError === true });
  }
  return items;
}

export type GetTranscriptInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly timelineId?: string | null;
  readonly afterDepth?: number;
  /** Read the newest turns first: the page is the `limit` turns below `beforeDepth` (the newest when null), still oldest first inside the page. */
  readonly newestFirst?: boolean;
  readonly beforeDepth?: number | null;
  readonly limit?: number;
  /** Read of each turn only the message that opened it and its newest `tail` messages. */
  readonly tail?: number;
};

export type GetTranscriptOutput = {
  readonly timeline: SessionTimeline;
  readonly items: readonly TranscriptTurn[];
  readonly nextAfterDepth: number | null;
  /** With `newestFirst`: the depth of the oldest turn of this page when an older one is left, else null. */
  readonly nextBeforeDepth: number | null;
};

async function wholeTurns(env: SessionEnv, page: readonly SessionTurn[]): Promise<TranscriptTurn[]> {
  const ids = page.map((turn) => turn.id);
  const messagesOf = new Map<string, SessionMessage[]>(ids.map((id) => [id, []]));
  for (const stored of await env.uow.messages.ofTurns(ids)) {
    messagesOf.get(stored.turnId)?.push(stored);
  }
  const callsOf = new Map<string, SessionToolCall[]>(ids.map((id) => [id, []]));
  for (const call of await env.uow.toolCalls.ofTurns(ids)) {
    callsOf.get(call.turnId)?.push(call);
  }
  return page.map((turn) => transcriptTurn(turn, messagesOf.get(turn.id) ?? [], callsOf.get(turn.id) ?? []));
}

export async function getTranscript(env: SessionEnv, input: GetTranscriptInput): Promise<GetTranscriptOutput> {
  const afterDepth = input.afterDepth ?? 0;
  const limit = input.limit ?? 20;
  requireIntRange("afterDepth", afterDepth, 0);
  requireIntRange("limit", limit, 1, 200);
  const beforeDepth = input.beforeDepth ?? null;
  if (beforeDepth !== null) requireIntRange("beforeDepth", beforeDepth, 0);
  if (input.tail !== undefined) requireIntRange("tail", input.tail, 1, 200);
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View });
  const timeline = await timelineOf(env, session, input.timelineId);
  const newestFirst = input.newestFirst === true;
  const { turns: page, more } = newestFirst
    ? await env.uow.turns.onTimelineBefore(timeline.id, { beforeDepth, limit })
    : await env.uow.turns.onTimelinePage(timeline.id, { afterDepth, limit });
  const items = input.tail === undefined ? await wholeTurns(env, page) : await transcriptWindows(env, page, { limit: input.tail, beforeSequence: null, withOpening: true });
  const last = page[page.length - 1];
  const first = page[0];
  return {
    timeline,
    items,
    nextAfterDepth: !newestFirst && more && last !== undefined ? last.depth : null,
    nextBeforeDepth: newestFirst && more && first !== undefined ? first.depth : null,
  };
}
