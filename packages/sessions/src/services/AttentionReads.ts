
import type { AiCaller } from "@agent-harness/core";
import type { WireTurnState } from "@agent-harness/core";
import type { Session } from "../records";
import type { SessionEnv } from "./Support";
import { withState } from "./SessionSubAgents";

export type AttentionSeed = {
  readonly turnState: WireTurnState | null;
  readonly pendingApprovals: number;
  readonly endedAt: Date | null;
  readonly lastActivityAt: Date;
  readonly viewedAt: Date | null;
};

export async function readAttentionSeeds(env: SessionEnv, caller: AiCaller, sessions: readonly Session[]): Promise<ReadonlyMap<string, AttentionSeed>> {
  const stated = await withState(env, sessions);
  const viewedOf = new Map<string, Date>();
  for (const tenant of new Set(sessions.map((session) => session.tenant))) {
    const ids = sessions.filter((session) => session.tenant === tenant).map((session) => session.id);
    for (const view of await env.uow.sessionViews.ofSessions(tenant, caller.id, ids)) {
      viewedOf.set(view.sessionId, view.viewedAt);
    }
  }
  const seeds = new Map<string, AttentionSeed>();
  for (const { session, lastEventAt } of stated) {
    seeds.set(session.id, {
      turnState: session.turnState as WireTurnState | null,
      pendingApprovals: session.pendingApprovals,
      endedAt: session.endedAt,
      lastActivityAt: lastEventAt ?? session.updatedAt ?? session.createdAt ?? env.clock.now(),
      viewedAt: viewedOf.get(session.id) ?? null,
    });
  }
  return seeds;
}
