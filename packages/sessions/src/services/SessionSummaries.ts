/**
 * A session's summaries: `getSessionSummary`, `listSessionSummaries`.
 *
 * A summary is made by the graph's `Summarize` node and kept by the journal as a revision on the timeline it was made on
 * (see `Journal.ts`); reading them is all the services do. A branch has its own revisions: a summary says what its branch
 * held, and a regenerated or edited branch that shares the earlier turns shares the transcript, not the rows.
 */

import type { AiCaller } from "@agent-harness/core/Caller";
import { SessionAction } from "../Access";
import type { SessionSummary } from "../records";
import { loadSession, timelineOf } from "./Support";
import type { SessionEnv } from "./Support";

export type GetSessionSummaryInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  /** The branch; the session's active one when left out. */
  readonly timelineId?: string | null;
};

export type GetSessionSummaryOutput = {
  /** The newest revision; null while the branch has not been summarised. */
  readonly summary: SessionSummary | null;
};

export async function getSessionSummary(env: SessionEnv, input: GetSessionSummaryInput): Promise<GetSessionSummaryOutput> {
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View });
  const timeline = await timelineOf(env, session, input.timelineId);
  return { summary: await env.uow.summaries.latest(session.id, timeline.id) };
}

export type ListSessionSummariesInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly timelineId?: string | null;
};

export type ListSessionSummariesOutput = {
  /** Newest revision first. */
  readonly items: readonly SessionSummary[];
};

export async function listSessionSummaries(
  env: SessionEnv,
  input: ListSessionSummariesInput,
): Promise<ListSessionSummariesOutput> {
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View });
  const timeline = await timelineOf(env, session, input.timelineId);
  return { items: await env.uow.summaries.revisions(session.id, timeline.id) };
}
