
import { aiMessagesCloseOpenToolCalls } from "@agent-harness/core/generation/index";
import type { AiMessage } from "@agent-harness/core/Authoring";
import { SessionConflict } from "./Errors";
import type { SessionMessage } from "./records/Message";
import { type SessionTurn, sessionTurnStateTerminal } from "./records/Turn";

export const TURN_ENDED_OPEN_CALL_REASON = "the turn's process stopped before this call finished";

export type TurnMessages = readonly [SessionTurn, readonly AiMessage[]];

export function hydrate(turns: readonly SessionTurn[], messages: readonly SessionMessage[]): AiMessage[] {
  return hydrateTurns(turns, messages).flatMap(([, group]) => [...group]);
}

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
    // Virtual repair on read: an ended turn never leaves a call open for the model; nothing is written.
    grouped.push([turn, aiMessagesCloseOpenToolCalls(ordered.map((stored) => stored.message), TURN_ENDED_OPEN_CALL_REASON)]);
  }
  return grouped;
}
