import { SessionActivity, type AiCaller } from "@agent-harness/core";
import { SessionAction } from "../Access";
import type { Session } from "../records";
import { type SessionEnv, sessionAccess } from "./Support";

export type SessionActivityEntry = { readonly sessionId: string; readonly projectId: string | null; readonly activity: SessionActivity };

export type SessionActivityInput = {
  readonly caller: AiCaller;
  readonly tenant: string;
  /** The sessions with a running process: the registries live in memory, outside the store. */
  readonly processSessionIds: readonly string[];
};

const ANCESTOR_DEPTH = 16;

/** Reads from what is running (open turns, running jobs, processes), never from a list of all sessions. No quiet time makes work stale. */
export async function readSessionActivity(env: SessionEnv, input: SessionActivityInput): Promise<readonly SessionActivityEntry[]> {
  const turns = await env.uow.turns.working();
  const jobs = await env.uow.jobs.running();
  const turnOf = new Map(turns.map((turn) => [turn.sessionId, turn.turnId] as const));
  const busy = new Set([...jobs.map((job) => job.sessionId), ...input.processSessionIds]);

  const known = new Map<string, Session>();
  const load = async (ids: Iterable<string>): Promise<void> => {
    const missing = [...ids].filter((id) => !known.has(id));
    for (const session of await env.uow.sessions.byIds(missing)) known.set(session.id, session);
  };
  await load(new Set([...turnOf.keys(), ...busy]));

  const activity = new Map<string, SessionActivity>();
  for (const session of known.values()) {
    const turnId = turnOf.get(session.id);
    const latest = turnId === undefined || session.activeTimelineId === null ? undefined : (await env.uow.turns.tailOfTimeline(session.activeTimelineId, 1))[0];
    if (latest !== undefined && latest.id === turnId) {
      activity.set(session.id, latest.snapshot["activity"] === SessionActivity.Background ? SessionActivity.Background : SessionActivity.Turn);
    } else if (busy.has(session.id)) {
      activity.set(session.id, SessionActivity.Background);
    }
  }

  let level: readonly Session[] = [...known.values()].filter((session) => activity.has(session.id));
  for (let depth = 0; depth < ANCESTOR_DEPTH && level.length > 0; depth += 1) {
    const parentIds = new Set(level.flatMap((session) => (session.parentSessionId === null ? [] : [session.parentSessionId])));
    await load(parentIds);
    const next: Session[] = [];
    for (const id of parentIds) {
      const parent = known.get(id);
      if (parent !== undefined && !activity.has(id)) {
        activity.set(id, SessionActivity.Background);
        next.push(parent);
      }
    }
    level = next;
  }

  const projectOf = async (session: Session): Promise<string | null> => {
    let current: Session | undefined = session;
    for (let depth = 0; depth < ANCESTOR_DEPTH && current !== undefined; depth += 1) {
      const binding = await env.uow.sessionProjects.get(current.id);
      if (binding !== null) return binding.projectId;
      if (current.parentSessionId === null) return null;
      await load([current.parentSessionId]);
      current = known.get(current.parentSessionId);
    }
    return null;
  };

  const items: SessionActivityEntry[] = [];
  for (const [sessionId, state] of activity) {
    const session = known.get(sessionId) as Session;
    if (session.tenant === input.tenant && (await sessionAccess(env, input.caller, session, SessionAction.View))) {
      items.push({ sessionId, projectId: await projectOf(session), activity: state });
    }
  }
  return items;
}
