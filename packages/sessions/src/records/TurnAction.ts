import { newId } from "@agent-harness/core";
import type { Init } from "./Init";
import { DEFAULT_TENANT } from "./Session";

/** What a person or agent did to a turn: the kinds of `turn_actions` (wire values, snake_case). */
export const TurnActionKind = {
  Start: "start",
  Steer: "steer",
  Cancel: "cancel",
  Answer: "answer",
} as const;
export type TurnActionKind = (typeof TurnActionKind)[keyof typeof TurnActionKind];

/**
 * One action on a turn and who did it (`turn_actions`): append-only, so the rows are the history. The service writes the row in the
 * same unit as the change, and the turn events (`turn.started`, `turn.cancel_requested`, `turn.cancelled`) read the actor from the
 * latest row of their kind. A system action (a sweep, a sub-agent's end) has no actor: `actorId` and `actorKind` are null.
 */
export type SessionTurnAction = {
  id: string;
  tenant: string;
  sessionId: string;
  turnId: string;
  /** The request that carried the action, when there is one. */
  requestId: string | null;
  kind: TurnActionKind;
  actorId: string | null;
  /** An `EventActorKind` value (person, agent), null for the system. */
  actorKind: string | null;
  /** The reason code of a cancel. */
  reason: string | null;
  at: Date | null;
};

export function newSessionTurnAction(init: Init<SessionTurnAction, "sessionId" | "turnId" | "kind">): SessionTurnAction {
  return { id: newId(), tenant: DEFAULT_TENANT, requestId: null, actorId: null, actorKind: null, reason: null, at: null, ...init };
}
