
import { requireInput } from "./Support";
import type { SessionEnv } from "./Support";

export const MAX_TEAM_ASSIGNMENTS = 500;

export type AssignSessionTeamsInput = {
  readonly tenant: string;
  readonly teams: Readonly<Record<string, string>>;
};

export type AssignSessionTeamsOutput = {
  readonly sessions: number;
  readonly memories: number;
};

function ascending(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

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
