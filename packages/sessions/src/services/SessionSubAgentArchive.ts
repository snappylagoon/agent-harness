/**
 * Archiving finished sub-agents (docs/JOBS_AND_SUBAGENT_SESSIONS.md, "Lifetime and archive").
 *
 * `archiveExpiredSubAgents` is the one owner of the move: a sub-agent whose life (`subAgentLifeOf`, read off persisted facts) is
 * `completed` for `ttlSeconds` is moved to `closed` with the session's own `Close` move, which keeps `parentSessionId` (what it is
 * archived under) and publishes `session.updated` through the unit's bus path. The host runs it on its recovery loop. It reads
 * the ended time of the latest turn, so a restart neither loses a pending expiry nor repeats one: a session already closed is
 * not read, and the move is one conditional update (two sweepers at once: one wins). `restoreSubAgent` is the `Reopen` move.
 */

import { emitSessionEnd } from "../Hooks";
import { SessionMoveKind, SessionState, SubAgentLifeEvent, subAgentLifeOf, subAgentLifeStep } from "../records";
import { SUBAGENT_SESSION_TYPE, withState } from "./SessionSubAgents";
import type { SessionEnv } from "./Support";

/** The most finished sub-agents one sweep reads. */
export const SUBAGENT_SWEEP_LIMIT = 500;

export type ArchiveExpiredSubAgentsInput = {
  /** How long a finished sub-agent stays active, in seconds. */
  readonly ttlSeconds: number;
};

/** The ids archived by this sweep. Does not commit: the caller's unit does. */
export async function archiveExpiredSubAgents(env: SessionEnv, input: ArchiveExpiredSubAgentsInput): Promise<readonly string[]> {
  const candidates = (await env.uow.sessions.list({ sessionType: SUBAGENT_SESSION_TYPE, state: SessionState.Active, limit: SUBAGENT_SWEEP_LIMIT })).filter(
    (session) => session.parentSessionId !== null,
  );
  if (candidates.length === 0) {
    return [];
  }
  const holdingJobs = new Set((await env.uow.jobs.running()).flatMap((job) => (job.childSessionId === null ? [job.sessionId] : [job.sessionId, job.childSessionId])));
  const now = env.clock.now();
  const archived: string[] = [];
  for (const { session } of await withState(env, candidates)) {
    if (holdingJobs.has(session.id)) {
      continue;
    }
    const life = subAgentLifeOf({ sessionState: session.state, turnState: session.turnState, endedAt: session.endedAt, pendingApprovals: session.pendingApprovals });
    if (subAgentLifeStep(life, SubAgentLifeEvent.Expired, { at: now, ttlSeconds: input.ttlSeconds }) === null) {
      continue;
    }
    if (await env.uow.sessions.move(session, SessionMoveKind.Close)) {
      emitSessionEnd(env, session, { reason: "closed", fromState: SessionState.Active, toState: SessionState.Closed });
      archived.push(session.id);
    }
  }
  return archived;
}

/** Bring an archived sub-agent back (the lead's message to it, or the same as a person's restore). False when it was not archived. Does not commit. */
export async function reopenArchivedSubAgent(env: SessionEnv, sessionId: string): Promise<boolean> {
  const session = await env.uow.sessions.get(sessionId);
  return session !== null && session.state === SessionState.Closed && (await env.uow.sessions.move(session, SessionMoveKind.Reopen));
}
