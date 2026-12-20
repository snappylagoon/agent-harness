
import type { AiCaller } from "@agent-harness/core";
import { newSessionView } from "../records";
import { type SessionEnv, loadSession } from "./Support";

export type MarkSeenInput = { readonly caller: AiCaller; readonly sessionId: string };
export type MarkSeenOutput = { readonly sessionId: string; readonly viewedAt: Date };

export async function markSeen(env: SessionEnv, input: MarkSeenInput): Promise<MarkSeenOutput> {
  const session = await loadSession(env, input.sessionId, input.caller);
  const viewedAt = env.clock.now();
  await env.uow.sessionViews.upsert(newSessionView({ tenant: session.tenant, sessionId: session.id, viewerId: input.caller.id, viewedAt }));
  return { sessionId: session.id, viewedAt };
}
