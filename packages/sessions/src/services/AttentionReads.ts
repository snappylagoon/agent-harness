/**
 * The facts the attention tier is computed from (`sessions.attention`, docs/AGENT_SESSIONS.md "Attention tiers"), read for many
 * sessions in a fixed number of queries: the newest turn (state, ended_at, last event), the pending approvals, and the caller's
 * `viewed_at`. No per-session query.
 */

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
  /** The caller's own view of the session. */
  readonly viewedAt: Date | null;
};

/** The facts of every session in `sessions`, by id. The caller's right to view them is checked by whoever listed them. */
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
