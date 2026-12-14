import { assertNever } from "@agent-harness/core";
import { SessionState } from "./Session";
import { type SessionTurnState, sessionTurnStateTerminal } from "./Turn";

/** How long a finished sub-agent stays in its lead's active list before it is archived, in seconds (the host's `loops.recovery.subAgentTtlSeconds`). */
export const DEFAULT_SUBAGENT_TTL_SECONDS = 120;

/**
 * The visibility lifecycle of a sub-agent's session (docs/JOBS_AND_SUBAGENT_SESSIONS.md, "Lifetime and archive"), derived from
 * persisted facts only (never from a timer held in memory), so a restart loses and repeats nothing.
 *
 * - `active`: its latest turn has not ended (or it has none yet), or it holds an ask for a person.
 * - `completed`: its latest turn ended (any terminal state: done, failed, canceled, timed out) at `completedAt`; it leaves the
 *   active list once `completedAt + ttl` has passed.
 * - `archived`: the session is `closed`. It keeps `parentSessionId`, which is what it is archived under.
 */
export const SubAgentLifeKind = { Active: "active", Completed: "completed", Archived: "archived" } as const;
export type SubAgentLifeKind = (typeof SubAgentLifeKind)[keyof typeof SubAgentLifeKind];

export type SubAgentLife =
  | { readonly kind: typeof SubAgentLifeKind.Active }
  | { readonly kind: typeof SubAgentLifeKind.Completed; readonly completedAt: Date }
  | { readonly kind: typeof SubAgentLifeKind.Archived };

/** What happens to it (facts, not commands): a turn started (a message resumed it), a turn ended, the ttl ran out, a person's or lead's restore. */
export const SubAgentLifeEvent = { TurnStarted: "turn_started", TurnEnded: "turn_ended", Expired: "expired", Restored: "restored" } as const;
export type SubAgentLifeEvent = (typeof SubAgentLifeEvent)[keyof typeof SubAgentLifeEvent];

/** The persisted facts the life is read from. */
export type SubAgentFacts = {
  readonly sessionState: SessionState;
  /** The state of its latest turn on the active timeline; null before it has one. */
  readonly turnState: SessionTurnState | null;
  readonly endedAt: Date | null;
  /** Asks of it that wait for a person. */
  readonly pendingApprovals: number;
};

/** The life those facts mean. Total: a closed session is archived whatever its turn says. */
export function subAgentLifeOf(facts: SubAgentFacts): SubAgentLife {
  if (facts.sessionState === SessionState.Closed) {
    return { kind: SubAgentLifeKind.Archived };
  }
  if (facts.turnState !== null && facts.endedAt !== null && facts.pendingApprovals === 0 && sessionTurnStateTerminal(facts.turnState)) {
    return { kind: SubAgentLifeKind.Completed, completedAt: facts.endedAt };
  }
  return { kind: SubAgentLifeKind.Active };
}

/** Whether a completed sub-agent has outlived `ttlSeconds` at `now`. */
export function subAgentExpired(life: SubAgentLife, now: Date, ttlSeconds: number): boolean {
  return life.kind === SubAgentLifeKind.Completed && now.getTime() - life.completedAt.getTime() >= ttlSeconds * 1000;
}

/**
 * The transition table. `at` is when a `turn_ended` happened and `expired` needs `now` and `ttlSeconds`; null: the event is
 * stale or a duplicate for that life and changes nothing (an archived session is not archived twice, a restored one is not
 * restored twice, and a turn that ends in an archived session leaves it archived).
 *
 * | from \ event | turn_started | turn_ended | expired | restored |
 * |---|---|---|---|---|
 * | active | (same) | completed | null | null |
 * | completed | active | completed (new time) | archived when due | null |
 * | archived | active (the lead's message restores it) | null | null | active |
 */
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
