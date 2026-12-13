/**
 * What waits for a person, across sessions: `listWaiting`.
 *
 * A client that shows "3 things need you" must not open each session. A turn waits for a person in two ways: it **holds** a
 * call (`awaiting_approval`: its process waits, and the call is `awaiting_reply` in the session's tool calls, with its input
 * and deadline), or it is **suspended** (`awaiting_input`: what it waits on is in its `suspension`, one item per ask). This
 * lists both over the sessions the caller may view, oldest first, one item per ask. It only reads.
 *
 * The page is of turns, not of items: `limit` turns after the first `cursor` turns (the cursor is a count, opaque to a client),
 * so a turn with two asks gives two items on one page.
 */

import { AiSuspensionSchema } from "@agent-harness/agent";
import type { AiCaller } from "@agent-harness/core";
import { visibilityNothing } from "../Access";
import { SessionRefused } from "../Errors";
import { SessionTurnState } from "../records";
import type { SessionTurn } from "../records";
import { requireIntRange } from "./Support";
import type { SessionEnv } from "./Support";

export type ListWaitingInput = {
  readonly caller: AiCaller;
  /** From a previous page's `nextCursor`. */
  readonly cursor?: string | null;
  /** Turns in a page: 1 to 500; 100 when left out. */
  readonly limit?: number;
};

export type WaitingItem = {
  readonly sessionId: string;
  readonly turnId: string;
  readonly turnState: SessionTurnState;
  readonly kind: "approval" | "question";
  /** What `answerTurn` takes: `approve:<tool_use_id>` or the ask's own id. */
  readonly askId: string;
  /** The tool the approval is about, or `question`. */
  readonly tool: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly title: string;
  readonly description: string;
  readonly deadline: Date | null;
};

export type ListWaitingOutput = {
  readonly items: readonly WaitingItem[];
  readonly nextCursor: string | null;
};

/** A call a held turn has asked a person about (`AiToolCallState.AwaitingReply`). */
const AWAITING_REPLY = "awaiting_reply";

function offsetOf(cursor: string | null | undefined): number {
  if (cursor === undefined || cursor === null) {
    return 0;
  }
  const offset = Number(cursor);
  if (!/^\d+$/.test(cursor) || !Number.isSafeInteger(offset)) {
    throw new SessionRefused("invalid_cursor", "the cursor is not one this list gave");
  }
  return offset;
}

async function itemsOf(env: SessionEnv, turn: SessionTurn): Promise<readonly WaitingItem[]> {
  const base = { sessionId: turn.sessionId, turnId: turn.id, turnState: turn.state };
  if (turn.state === SessionTurnState.AwaitingApproval) {
    const calls = (await env.uow.toolCalls.ofTurn(turn.id)).filter((row) => row.state === AWAITING_REPLY);
    return calls.map((row) => ({
      ...base,
      kind: "approval" as const,
      askId: `approve:${row.toolUseId}`,
      tool: row.call.name,
      input: row.call.input,
      title: `Approve ${row.call.name}`,
      description: "",
      deadline: row.deadline,
    }));
  }
  return AiSuspensionSchema.parse(turn.suspension).waiting.map((waiting) => ({
    ...base,
    kind: waiting.kind,
    askId: waiting.ask.id,
    tool: waiting.kind === "question" ? "question" : waiting.call.name,
    input: waiting.call.input,
    title: waiting.ask.title,
    description: waiting.ask.description,
    deadline: waiting.deadline,
  }));
}

/** The turns of the sessions the caller may view that wait on a person, as one item per ask, oldest first. */
export async function listWaiting(env: SessionEnv, input: ListWaitingInput): Promise<ListWaitingOutput> {
  const limit = input.limit ?? 100;
  requireIntRange("limit", limit, 1, 500);
  const offset = offsetOf(input.cursor);
  const visible = env.access.visibility(input.caller);
  if (visibilityNothing(visible)) {
    return { items: [], nextCursor: null };
  }
  const turns = await env.uow.turns.waiting({ visible }, { limit: limit + 1, offset });
  const page = turns.slice(0, limit);
  const items: WaitingItem[] = [];
  for (const turn of page) {
    items.push(...(await itemsOf(env, turn)));
  }
  return { items, nextCursor: turns.length > limit ? String(offset + limit) : null };
}
