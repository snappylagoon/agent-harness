/**
 * A session's team, given after it was made: `assignSessionTeams` (specs/session-memory-search/team-partition.md, T8).
 *
 * A session's `teamRef` is set when it is made and never changed. Sessions (and their facts) from before teams have none;
 * a client that knows which team each ran for backfills it here, once:
 *
 * - **Only what has none is set**, on the session and on each of its facts: a team set already is never replaced, so a
 *   repeat (or a concurrent creation that set one) changes nothing. Idempotent.
 * - **A fact takes its session's team as it stands after the fill**: the given one, or the one the session already had.
 * - **Only the tenant's sessions**: another tenant's, or an unknown id, is left out (not refused), so a backfill does not
 *   learn which ids exist elsewhere.
 * - **Clusters are not resolved again.** A legacy cluster whose members end up in two teams keeps its links.
 */

import { requireInput } from "./Support";
import type { SessionEnv } from "./Support";

/** The most sessions one call assigns: one unit, a few statements per distinct team. */
export const MAX_TEAM_ASSIGNMENTS = 500;

export type AssignSessionTeamsInput = {
  /** The host's: a service passes its connection's, never a client's word. */
  readonly tenant: string;
  /** Session id to the client's team ref. */
  readonly teams: Readonly<Record<string, string>>;
};

export type AssignSessionTeamsOutput = {
  /** Sessions given a team. */
  readonly sessions: number;
  /** Facts given a team. */
  readonly memories: number;
};

function ascending(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Give each of the tenant's sessions in `teams` its team where it has none, and each of their facts with none its session's team. Does not commit. */
export async function assignSessionTeams(
  env: SessionEnv,
  input: AssignSessionTeamsInput,
): Promise<AssignSessionTeamsOutput> {
  requireInput(input.tenant.length > 0, "tenant must not be empty");
  const entries = Object.entries(input.teams);
  requireInput(entries.length <= MAX_TEAM_ASSIGNMENTS, `teams holds at most ${MAX_TEAM_ASSIGNMENTS} sessions`);
  requireInput(
    entries.every(([, team]) => team.length > 0),
    "a team must not be empty",
  );
  const uow = env.uow;
  const current = await uow.sessions.teamsOf(
    input.tenant,
    entries.map(([id]) => id),
  );
  const byTeam = new Map<string, string[]>();
  for (const [sessionId, team] of entries) {
    if (current.has(sessionId) && current.get(sessionId) === null) {
      byTeam.set(team, [...(byTeam.get(team) ?? []), sessionId]);
    }
  }
  let sessions = 0;
  for (const team of [...byTeam.keys()].sort(ascending)) {
    sessions += await uow.sessions.fillTeam(input.tenant, byTeam.get(team) ?? [], team);
  }
  // Read again: a session another unit gave a team meanwhile keeps it, and its facts take that one.
  const standing = await uow.sessions.teamsOf(input.tenant, [...current.keys()]);
  const factsByTeam = new Map<string, string[]>();
  for (const [sessionId, team] of standing) {
    if (team !== null) {
      factsByTeam.set(team, [...(factsByTeam.get(team) ?? []), sessionId]);
    }
  }
  let memories = 0;
  for (const team of [...factsByTeam.keys()].sort(ascending)) {
    memories += await uow.memories.fillTeam(factsByTeam.get(team) ?? [], team);
  }
  return { sessions, memories };
}
