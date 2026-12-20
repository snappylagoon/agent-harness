import { assertNever } from "@agent-harness/core";
import { SessionState } from "./Session";
import { type SessionTurnState, sessionTurnStateTerminal } from "./Turn";

export const DEFAULT_SUBAGENT_TTL_SECONDS = 120;

export const SubAgentLifeKind = { Active: "active", Completed: "completed", Archived: "archived" } as const;
export type SubAgentLifeKind = (typeof SubAgentLifeKind)[keyof typeof SubAgentLifeKind];

export type SubAgentLife =
  | { readonly kind: typeof SubAgentLifeKind.Active }
  | { readonly kind: typeof SubAgentLifeKind.Completed; readonly completedAt: Date }
  | { readonly kind: typeof SubAgentLifeKind.Archived };

export const SubAgentLifeEvent = { TurnStarted: "turn_started", TurnEnded: "turn_ended", Expired: "expired", Restored: "restored" } as const;
export type SubAgentLifeEvent = (typeof SubAgentLifeEvent)[keyof typeof SubAgentLifeEvent];

export type SubAgentFacts = {
  readonly sessionState: SessionState;
  readonly turnState: SessionTurnState | null;
  readonly endedAt: Date | null;
  readonly pendingApprovals: number;
};

export function subAgentLifeOf(facts: SubAgentFacts): SubAgentLife {
  if (facts.sessionState === SessionState.Closed) {
    return { kind: SubAgentLifeKind.Archived };
  }
  if (facts.turnState !== null && facts.endedAt !== null && facts.pendingApprovals === 0 && sessionTurnStateTerminal(facts.turnState)) {
    return { kind: SubAgentLifeKind.Completed, completedAt: facts.endedAt };
  }
  return { kind: SubAgentLifeKind.Active };
}

export function subAgentExpired(life: SubAgentLife, now: Date, ttlSeconds: number): boolean {
  return life.kind === SubAgentLifeKind.Completed && now.getTime() - life.completedAt.getTime() >= ttlSeconds * 1000;
}

export function subAgentLifeStep(life: SubAgentLife, event: SubAgentLifeEvent, input: { readonly at: Date; readonly ttlSeconds: number }): SubAgentLife | null {
  switch (event) {
    case SubAgentLifeEvent.TurnStarted:
      return life.kind === SubAgentLifeKind.Active ? life : { kind: SubAgentLifeKind.Active };
    case SubAgentLifeEvent.TurnEnded:
      return life.kind === SubAgentLifeKind.Archived ? null : { kind: SubAgentLifeKind.Completed, completedAt: input.at };
    case SubAgentLifeEvent.Expired:
      return subAgentExpired(life, input.at, input.ttlSeconds) ? { kind: SubAgentLifeKind.Archived } : null;
    case SubAgentLifeEvent.Restored:
      return life.kind === SubAgentLifeKind.Archived ? { kind: SubAgentLifeKind.Active } : null;
    default:
      return assertNever(event);
  }
}
