/**
 * The seen marker (`sessions.mark_seen`): the caller opened a session. It stamps `viewed_at` with the server's clock for the
 * caller as viewer (a row per session and viewer, `session_views`), so a delegate's `done` turns `idle` for that person only.
 */

import type { AiCaller } from "@agent-harness/core";
import { newSessionView } from "../records";
import { type SessionEnv, loadSession } from "./Support";

export type MarkSeenInput = { readonly caller: AiCaller; readonly sessionId: string };
export type MarkSeenOutput = { readonly sessionId: string; readonly viewedAt: Date };

/** Requires the right to view the session (`session_not_found` otherwise); a second call moves the time forward. */
export async function markSeen(env: SessionEnv, input: MarkSeenInput): Promise<MarkSeenOutput> {
  const session = await loadSession(env, input.sessionId, input.caller);
  const viewedAt = env.clock.now();
  await env.uow.sessionViews.upsert(newSessionView({ tenant: session.tenant, sessionId: session.id, viewerId: input.caller.id, viewedAt }));
  return { sessionId: session.id, viewedAt };
}
