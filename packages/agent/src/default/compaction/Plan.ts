import { AiRole, roughTokenCounter, type AiMessage } from "@agent-harness/core";
import type { AiTokenCounter } from "@agent-harness/core/Authoring";

export type CompactionTurn = { readonly turnId: string; readonly messages: readonly AiMessage[] };

export type CompactionPlanInput = {
  /** Oldest first. */
  readonly turns: readonly CompactionTurn[];
  /** The turn in flight; null when none runs (`/compact`). */
  readonly runningTurnId: string | null;
  /**
   * The stored turn summaries by turn id, only rows that have a summary. `throughMessageId` null: the whole turn is
   * covered. Set: covered up to and with that message.
   */
  readonly summaries: ReadonlyMap<string, { readonly throughMessageId: string | null }>;
  /** The last message that the previous compact block covers, or null when there is no block. */
  readonly compactedThrough: string | null;
  readonly recentTokens: number;
  readonly longTurnTokens: number;
  readonly counter?: AiTokenCounter;
  /** The size of content against `recentTokens`, when only a part of each message is sent. */
  readonly recentCounter?: AiTokenCounter;
};

export type CompactionOldTurn = {
  readonly turnId: string;
  /** The part of the turn that leaves the model input. */
  readonly messages: readonly AiMessage[];
  readonly first: AiMessage;
  readonly last: AiMessage;
  /** The whole turn is over `long_turn_tokens`: the block also takes its summary. */
  readonly long: boolean;
};

export type CompactionSummaryCall = {
  readonly turnId: string;
  /** Only what no stored summary covers. */
  readonly messages: readonly AiMessage[];
  /** The stored summary that the call extends ends here; null when there is none. */
  readonly previousThroughMessageId: string | null;
  /** What the new row records: null for a finished turn, the last message of the span for the running turn. */
  readonly throughMessageId: string | null;
};

export type CompactionPlan = {
  /** The first user message of the running turn. It stays as it is and is not part of `recent`. */
  readonly currentRequest: AiMessage | null;
  /** The newest content, oldest first. It is over `recentTokens` when the newest item alone is. */
  readonly recent: readonly AiMessage[];
  readonly oldTurns: readonly CompactionOldTurn[];
  readonly summaryCalls: readonly CompactionSummaryCall[];
};

/** A tool call with its results, or one other message. */
type Item = { readonly turnId: string; readonly messages: AiMessage[] };

function itemsOf(turnId: string, messages: readonly AiMessage[]): Item[] {
  const items: Item[] = [];
  let calls: Item | null = null;
  for (const message of messages) {
    if (message.role === AiRole.TOOL && calls !== null) {
      calls.messages.push(message);
      continue;
    }
    const item: Item = { turnId, messages: [message] };
    calls = message.content.some((part) => part.kind === "tool_use") ? item : null;
    items.push(item);
  }
  return items;
}

function idOf(message: AiMessage): string {
  if (message.id === null) {
    throw new Error("a stored turn message has an id");
  }
  return message.id;
}

/** The index after the message with this id; 0 when it is not in the list. */
const indexAfter = (messages: readonly AiMessage[], id: string | null): number =>
  id === null ? 0 : messages.findIndex((message) => message.id === id) + 1;

export function planCompaction(input: CompactionPlanInput): CompactionPlan {
  const counter = input.counter ?? roughTokenCounter;
  const turns = input.turns.map((turn) => ({ turnId: turn.turnId, messages: turn.messages.filter((message) => message.role.sent) }));
  const running = turns.find((turn) => turn.turnId === input.runningTurnId);
  const currentRequest = running?.messages.find((message) => message.role === AiRole.USER) ?? null;

  const all = turns.flatMap((turn) => turn.messages);
  const blocked = new Set(all.slice(0, indexAfter(all, input.compactedThrough)));
  const items = turns.flatMap((turn) =>
    itemsOf(
      turn.turnId,
      turn.messages.filter((message) => message !== currentRequest && !blocked.has(message)),
    ),
  );

  let cut = items.length;
  let size = 0;
  while (cut > 0) {
    size += (input.recentCounter ?? counter)((items[cut - 1] as Item).messages);
    if (size > input.recentTokens && cut < items.length) {
      break;
    }
    cut -= 1;
  }
  const old = items.slice(0, cut);

  const oldTurns: CompactionOldTurn[] = [];
  const summaryCalls: CompactionSummaryCall[] = [];
  for (const turn of turns) {
    const messages = old.filter((item) => item.turnId === turn.turnId).flatMap((item) => item.messages);
    const first = messages[0];
    const last = messages.at(-1);
    if (first === undefined || last === undefined) {
      continue;
    }
    const long = counter(turn.messages) > input.longTurnTokens;
    oldTurns.push({ turnId: turn.turnId, messages, first, last, long });
    const stored = input.summaries.get(turn.turnId);
    if (!long || (stored !== undefined && stored.throughMessageId === null)) {
      continue;
    }
    const isRunning = turn === running;
    // A finished turn is summarised whole, so no later compaction calls for it again.
    const end = isRunning ? turn.messages.indexOf(last) + 1 : turn.messages.length;
    const previousThroughMessageId = stored?.throughMessageId ?? null;
    const span = turn.messages.slice(indexAfter(turn.messages, previousThroughMessageId), end);
    const spanEnd = span.at(-1);
    if (spanEnd === undefined) {
      continue;
    }
    summaryCalls.push({
      turnId: turn.turnId,
      messages: span,
      previousThroughMessageId,
      throughMessageId: isRunning ? idOf(spanEnd) : null,
    });
  }

  return { currentRequest, recent: items.slice(cut).flatMap((item) => item.messages), oldTurns, summaryCalls };
}
