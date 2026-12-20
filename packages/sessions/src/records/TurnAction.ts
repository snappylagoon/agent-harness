import { newId } from "@agent-harness/core";
import type { Init } from "./Init";
import { DEFAULT_TENANT } from "./Session";

export const TurnActionKind = {
  Start: "start",
  Steer: "steer",
  Cancel: "cancel",
  Answer: "answer",
} as const;
export type TurnActionKind = (typeof TurnActionKind)[keyof typeof TurnActionKind];

export type SessionTurnAction = {
  id: string;
  tenant: string;
  sessionId: string;
  turnId: string;
  requestId: string | null;
  kind: TurnActionKind;
  actorId: string | null;
  actorKind: string | null;
  reason: string | null;
  at: Date | null;
};

export function newSessionTurnAction(init: Init<SessionTurnAction, "sessionId" | "turnId" | "kind">): SessionTurnAction {
  return { id: newId(), tenant: DEFAULT_TENANT, requestId: null, actorId: null, actorKind: null, reason: null, at: null, ...init };
}
