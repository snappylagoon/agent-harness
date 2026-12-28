import { TurnTrigger } from "@agent-harness/core";
import { SessionState, SessionTurnState, TRUSTED_METADATA, type Session, type SessionTurn } from "../records";
import { turnRequestOf } from "./TurnRequest";
import { sendMessage } from "./SessionQueue";
import type { SessionEnv } from "./Support";

/** What the model is told when a restart cut its turn short. */
export const RESTART_CONTINUE_PROMPT =
  "Continue where you left off. Your last turn was cut short by a restart, so a command or other action it started may have finished or may still be running. Before you repeat one that changes state, confirm it did not take effect and is not still running; if you cannot tell, say so instead of repeating it.";

/** A turn quiet for longer than this (1 hour) is not continued: opening the app days later must not restart old work. */
export const CONTINUE_MAX_AGE_SECONDS = 3600;
export const MAX_CONTINUATION_CHAIN = 3;
export const CONTINUATION_WINDOW_MS = 5 * 60 * 1000;

export const ContinuationBlock = {
  NotRunning: "not_running",
  Stopped: "stopped",
  SessionClosed: "session_closed",
  ChildSession: "child_session",
  ChainLimit: "chain_limit",
} as const;
export type ContinuationBlock = (typeof ContinuationBlock)[keyof typeof ContinuationBlock];

/** How many restart continuations lead to this turn, each started inside the window. */
export function continuationChainOf(turn: SessionTurn, ancestors: ReadonlyMap<string, SessionTurn>, now: Date): number {
  let count = 0;
  let at: SessionTurn | undefined = turn;
  while (at !== undefined && at.trigger === TurnTrigger.RestartContinuation) {
    const started = at.startedAt ?? at.lastEventAt;
    if (started === null || now.getTime() - started.getTime() > CONTINUATION_WINDOW_MS) break;
    count += 1;
    at = at.continuesTurnId === null ? undefined : ancestors.get(at.continuesTurnId);
  }
  return count;
}

/** Why a cut-short turn is not continued, or null when it may be. A turn waiting for approval is never continued. */
export function continuationBlock(turn: SessionTurn, session: Session | null, chain: number): ContinuationBlock | null {
  if (turn.state !== SessionTurnState.Running) return ContinuationBlock.NotRunning;
  if (turn.cancelRequestedAt !== null) return ContinuationBlock.Stopped;
  if (session === null || session.state === SessionState.Closed) return ContinuationBlock.SessionClosed;
  if (session.parentSessionId !== null) return ContinuationBlock.ChildSession;
  if (chain >= MAX_CONTINUATION_CHAIN) return ContinuationBlock.ChainLimit;
  return null;
}

/** Queue a continuation of a turn the sweep has just closed. Returns the new turn id, or null. */
export async function continueCutShortTurn(env: SessionEnv, turn: SessionTurn, before: { readonly state: SessionTurnState; readonly cancelRequestedAt: Date | null }): Promise<string | null> {
  const now = env.clock.now();
  const session = await env.uow.sessions.get(turn.sessionId);
  const chain = new Map<string, SessionTurn>();
  for (let at: SessionTurn | null = turn; at !== null && at.continuesTurnId !== null && chain.size < MAX_CONTINUATION_CHAIN + 1; ) {
    at = await env.uow.turns.get(at.continuesTurnId);
    if (at !== null) chain.set(at.id, at);
  }
  const blocked = continuationBlock({ ...turn, state: before.state, cancelRequestedAt: before.cancelRequestedAt }, session, continuationChainOf(turn, chain, now));
  if (blocked !== null) return null;
  try {
    const asked = turnRequestOf(turn.request);
    const metadata: Record<string, string> = {
      [TRUSTED_METADATA.Trigger]: TurnTrigger.RestartContinuation,
      [TRUSTED_METADATA.ContinuesTurnId]: turn.id,
    };
    if (turn.runtimeSessionId !== null && turn.harness !== null) {
      metadata[TRUSTED_METADATA.ResumeSessionId] = turn.runtimeSessionId;
      metadata[TRUSTED_METADATA.ResumeHarness] = turn.harness;
    }
    const sent = await sendMessage(env, {
      caller: asked.caller,
      sessionId: turn.sessionId,
      message: RESTART_CONTINUE_PROMPT,
      idempotencyKey: `restart-continue:${turn.id}`,
      settings: asked.settings,
      instructions: asked.instructions,
      agent: asked.agent,
      metadata,
      timelineId: turn.originTimelineId,
    });
    if (sent.turn === null) return null;
    sent.turn.continuesTurnId = turn.id;
    await env.uow.turns.save(sent.turn);
    await env.uow.commit();
    env.onTurnPending?.(sent.turn.id);
    return sent.turn.id;
  } catch (error) {
    console.warn(`turn ${turn.id} could not be continued after the restart`, error);
    await env.uow.rollback();
    return null;
  }
}
