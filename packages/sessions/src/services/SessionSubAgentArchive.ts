
import { emitSessionEnd } from "../Hooks";
import { SessionMoveKind, SessionState, SubAgentLifeEvent, subAgentLifeOf, subAgentLifeStep } from "../records";
import { cancelSessionCheckpoint } from "./SessionCheckpoints";
import { cancelFactsJobsOf } from "./SessionFactsJob";
import { cancelTitleJobsOf } from "./SessionTitleJob";
import { SUBAGENT_SESSION_TYPE, withState } from "./SessionSubAgents";
import type { SessionEnv } from "./Support";

export const SUBAGENT_SWEEP_LIMIT = 500;

export type ArchiveExpiredSubAgentsInput = {
  readonly ttlSeconds: number;
};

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
      cancelSessionCheckpoint(session);
      cancelFactsJobsOf(session.id);
      cancelTitleJobsOf(session.id);
      archived.push(session.id);
    }
  }
  return archived;
}

export async function reopenArchivedSubAgent(env: SessionEnv, sessionId: string): Promise<boolean> {
  const session = await env.uow.sessions.get(sessionId);
  return session !== null && session.state === SessionState.Closed && (await env.uow.sessions.move(session, SessionMoveKind.Reopen));
}
