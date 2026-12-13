/**
 * `hydrate`: a timeline's stored turns and messages, as the conversation the loop continues.
 *
 * The loop's state is its transcript, step records included (an approval, a repair, a routed choice, a summary), so a
 * hydrated history is **every stored message, in order, unchanged**: nothing is stripped, trimmed or re-dated here. That is
 * also what keeps the cache prefix stable. The model's provider caches an exact prefix from token zero, and a history that
 * is the same bytes as last turn's, plus the new messages, is a prefix it can read back. Anything that rewrote the front of
 * it (a current date, a trim) would make every token cold, so this function does none of that and a test pins it.
 *
 * It is pure: the caller loads the turns (in timeline order) and their messages, and passes them in.
 */

import type { AiMessage } from "@agent-harness/core/Messages";
import { SessionConflict } from "./Errors";
import type { SessionMessage } from "./records/Message";
import { type SessionTurn, sessionTurnStateTerminal } from "./records/Turn";

/** A turn with its messages, in order. */
export type TurnMessages = readonly [SessionTurn, readonly AiMessage[]];

/**
 * The messages of `turns`, turn by turn in the order given and message by message in `sequence`: `hydrateTurns`,
 * flattened.
 */
export function hydrate(turns: readonly SessionTurn[], messages: readonly SessionMessage[]): AiMessage[] {
  return hydrateTurns(turns, messages).flatMap(([, group]) => [...group]);
}

/**
 * Each turn with its messages, in the order given and by `sequence`: what `hydrate` flattens, and what a window of history
 * drops from the front, a turn at a time.
 *
 * Refused, because the loop would be handed a history it cannot trust: a turn that has not ended (its calls may be open), a
 * turn whose messages are not `0..n-1` (a message is missing), or a message id that appears twice (a call's result would
 * pair with the wrong request).
 */
export function hydrateTurns(turns: readonly SessionTurn[], messages: readonly SessionMessage[]): TurnMessages[] {
  const unfinished = turns.filter((turn) => !sessionTurnStateTerminal(turn.state));
  if (unfinished.length > 0) {
    throw new SessionConflict("turn_in_flight", `${unfinished.length} turn(s) of this timeline have not ended`);
  }
  const byTurn = new Map<string, SessionMessage[]>();
  for (const stored of messages) {
    const group = byTurn.get(stored.turnId);
    if (group === undefined) {
      byTurn.set(stored.turnId, [stored]);
    } else {
      group.push(stored);
    }
  }
  const grouped: TurnMessages[] = [];
  const seen = new Set<string>();
  for (const turn of turns) {
    const ordered = [...(byTurn.get(turn.id) ?? [])].sort((a, b) => a.sequence - b.sequence);
    if (ordered.some((stored, index) => stored.sequence !== index)) {
      throw new SessionConflict("history_incomplete", `turn ${turn.id} is missing a message`);
    }
    for (const stored of ordered) {
      if (seen.has(stored.id)) {
        throw new SessionConflict("history_ambiguous", `message id ${JSON.stringify(stored.id)} appears twice in this history`);
      }
      seen.add(stored.id);
    }
    grouped.push([turn, ordered.map((stored) => stored.message)]);
  }
  return grouped;
}
