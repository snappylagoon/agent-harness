/**
 * The first context of a turn: what the session gives the loop to start from, built from the database.
 *
 * The graph can only see what it is handed, and it cannot look anything up, so what comes from storage is made here, before
 * the loop starts: the stored history, fitted to the session's `summaries.session` options, and the facts the turn may recall.
 *
 * - **History is the stored transcript** (`hydrate`), whole. Under the `window` strategy the earliest *whole turns* are
 *   dropped until what is left fits `window_tokens` (never the last turn, and never part of one: a tool call is not
 *   separated from its result), and the cut moves in steps of `WINDOW_STEP_TURNS` turns, not every turn (see Cache). Under `summarize`, or none, nothing is dropped here: the graph `Summarize` node shrinks
 *   what the model is sent, and a summary it made earlier is a message in the transcript, so it is replayed as it was.
 * - **Memory is recalled, not injected whole** (`Recall.ts`, specs/session-memory-search A10). The session side finds
 *   candidates for the incoming message (never a fact of a turn this history holds) and hands them to the loop as a record
 *   on the turn's context, not a message. The graph's `memoryRecall` node judges them and leaves what fits its budget as a
 *   step record on the turn (stored like any step, so a transcript does not show it and a branch copies it). The request is
 *   built from it: one `user` message that says it is data, right before that turn's first message, never in the system
 *   text. The same record rebuilds the same message in every later request (`withRecall`, agent `records/Context.ts`), so
 *   the history, recalled facts included, is the same bytes as last turn's and its cached prefix holds. A turn the window
 *   or a summary drops takes its recall with it.
 * - **Cache.** The window drops the front of the history, so what a provider cached of it is cold from the cut on. The cut
 *   moves only when the turn count crosses a multiple of `WINDOW_STEP_TURNS` (a round-up of what must go), so the cached
 *   prefix is lost once per step instead of every turn. A `summarize` history only changes at a rollup.
 */

import type { AiMessage, OPERATIONS, OperationOptions } from "@agent-harness/core";
import { roughMessageTokens } from "@agent-harness/core/Tokens";
import type { TurnMessages } from "./Hydrate";
import { HistoryStrategy } from "./records/Settings";

/** What `summaries.session` says of the history a turn starts from (`strategy`, `window_tokens`). */
export type HistoryOptions = OperationOptions<typeof OPERATIONS["summaries.session"]["id"]>;

/** About how many tokens a message is (core `Tokens`: by character class, a file at a flat price). A trigger, not an invoice. */
export function estimatedTokens(message: AiMessage): number {
  return roughMessageTokens(message);
}

/**
 * How many turns the window cut moves by: the first kept turn is always a multiple of this (or the last turn). A provider
 * caches an exact prefix, and a cut that moves each turn makes the whole history cold each turn; moving it every 4th turn
 * costs one cold turn in 4 and keeps at most 3 extra turns of the oldest history beyond the minimum. Small enough that the
 * window stays close to `window_tokens` (rounding the cut up never exceeds it), large enough that a 20 turn session
 * pays 5 cold turns, not 20.
 */
export const WINDOW_STEP_TURNS = 4;

/**
 * The turns that start the next one: all of them, or under the `window` strategy the latest whole turns that fit
 * `window_tokens` (the last turn is always kept). The first kept turn is the first that fits, rounded up to a multiple of
 * `WINDOW_STEP_TURNS` by its index in `turns` (so the same stored transcript always gives the same cut), but never past
 * the last turn.
 */
export function fittedTurns(turns: readonly TurnMessages[], history: HistoryOptions): TurnMessages[] {
  let kept = [...turns];
  if (history.strategy === HistoryStrategy.Window && history.window_tokens !== undefined) {
    const sizes = kept.map(([, group]) => group.reduce((sum, message) => sum + estimatedTokens(message), 0));
    let total = sizes.reduce((sum, size) => sum + size, 0);
    let first = 0;
    while (total > history.window_tokens && first < kept.length - 1) {
      total -= sizes[first] ?? 0;
      first += 1;
    }
    const stepped = Math.ceil(first / WINDOW_STEP_TURNS) * WINDOW_STEP_TURNS;
    kept = kept.slice(Math.min(stepped, kept.length - 1));
  }
  return kept;
}

/** The messages of `fittedTurns`, in order: what the loop is handed as the conversation so far. */
export function fitHistory(turns: readonly TurnMessages[], history: HistoryOptions): AiMessage[] {
  return fittedTurns(turns, history).flatMap(([, group]) => [...group]);
}
